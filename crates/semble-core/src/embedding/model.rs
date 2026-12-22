//! Safetensors-backed mean-pooled and L2-normalized static embedding inference.

use std::{fs, path::Path};

use half::f16;
use rayon::prelude::*;
use safetensors::{tensor::Dtype, SafeTensors};
use tokenizers::{models::ModelWrapper, Tokenizer};

use crate::{Error, Result};

pub trait Embedder: Send + Sync {
    fn id(&self) -> &str;
    fn dimensions(&self) -> usize;
    fn encode(&self, texts: &[String]) -> Result<Vec<Vec<f32>>>;
}

pub struct StaticEmbedder {
    id: String,
    unknown: Option<u32>,
    tokenizer: Tokenizer,
    embeddings: Vec<f16>,
    dimensions: usize,
}

impl StaticEmbedder {
    pub fn load(model: &Path, tokenizer: &Path) -> Result<Self> {
        let bytes = fs::read(model).map_err(|error| Error::io(model, error))?;
        let tensors =
            SafeTensors::deserialize(&bytes).map_err(|error| Error::Model(error.to_string()))?;
        let tensor = tensors
            .tensor("embeddings")
            .map_err(|error| Error::Model(error.to_string()))?;
        if tensor.dtype() != Dtype::F16 || tensor.shape().len() != 2 {
            return Err(Error::Model(
                "embeddings must be a rank-2 F16 tensor".into(),
            ));
        }
        let rows = tensor.shape()[0];
        let dimensions = tensor.shape()[1];
        if rows == 0 || dimensions == 0 {
            return Err(Error::Model("embedding matrix must not be empty".into()));
        }
        let embeddings: Vec<_> = tensor
            .data()
            .as_chunks::<2>()
            .0
            .iter()
            .map(|value| f16::from_le_bytes(*value))
            .collect();
        if embeddings.iter().any(|value| !value.is_finite()) {
            return Err(Error::Model(
                "embedding matrix contains non-finite values".into(),
            ));
        }
        let tokens = fs::read(tokenizer).map_err(|error| Error::io(tokenizer, error))?;
        // Cached vectors also depend on the encoding algorithm, not just the weights.
        let id = format!("{}:l2-v2", super::assets::model_id(&bytes, &tokens));
        let tokenizer =
            Tokenizer::from_bytes(tokens).map_err(|error| Error::Model(error.to_string()))?;
        if tokenizer
            .get_vocab(true)
            .values()
            .any(|&id| id as usize >= rows)
        {
            return Err(Error::Model(
                "tokenizer IDs exceed the embedding matrix".into(),
            ));
        }
        let unknown = match tokenizer.get_model() {
            ModelWrapper::WordPiece(model) => Some(&model.unk_token),
            ModelWrapper::WordLevel(model) => Some(&model.unk_token),
            ModelWrapper::BPE(model) => model.unk_token.as_ref(),
            ModelWrapper::Unigram(_) => {
                return Err(Error::Model("unsupported Unigram tokenizer".into()))
            }
        }
        .map(|token| {
            tokenizer
                .token_to_id(token)
                .ok_or_else(|| Error::Model("unknown token missing from vocabulary".into()))
        })
        .transpose()?;
        // Each encoding is pooled separately. Fixed or rounded padding is not
        // source text, and can even displace real IDs from the 512-token limit.
        let mut tokenizer = tokenizer;
        let id = if tokenizer
            .get_padding()
            .is_some_and(|padding| match padding.strategy {
                tokenizers::PaddingStrategy::Fixed(length) => length > 0,
                tokenizers::PaddingStrategy::BatchLongest => {
                    padding.pad_to_multiple_of.is_some_and(|n| n > 1)
                }
            }) {
            tokenizer.with_padding(None);
            // Reuse existing indexes for configurations that never padded one input.
            format!("{id}:unpadded-pooling-v1")
        } else {
            id
        };
        Ok(Self {
            id,
            unknown,
            tokenizer,
            embeddings,
            dimensions,
        })
    }

    fn encode_one(&self, text: &str) -> Result<Vec<f32>> {
        let encoding = self
            .tokenizer
            .encode(text, false)
            .map_err(|error| Error::Model(error.to_string()))?;
        let ids = encoding
            .get_ids()
            .iter()
            .copied()
            .filter(|id| Some(*id) != self.unknown)
            .take(512);
        // At most 512 finite F16 values fit exactly in an F64 sum: F16
        // values are multiples of 2^-24 and their sum has magnitude < 2^25.
        let mut sums = vec![0.0_f64; self.dimensions];
        let mut count = 0_u32;
        for id in ids {
            let row = id as usize;
            let start = row * self.dimensions;
            let embedding = self
                .embeddings
                .get(start..start + self.dimensions)
                .ok_or_else(|| Error::Model("token ID outside the embedding matrix".into()))?;
            for (slot, value) in sums.iter_mut().zip(embedding) {
                *slot += value.to_f64();
            }
            count += 1;
        }
        let divisor = f64::from(count.max(1));
        let mut output: Vec<f32> = sums.into_iter().map(|sum| (sum / divisor) as f32).collect();
        normalize(&mut output);
        Ok(output)
    }
}

impl Embedder for StaticEmbedder {
    fn id(&self) -> &str {
        &self.id
    }
    fn dimensions(&self) -> usize {
        self.dimensions
    }
    fn encode(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        texts.par_iter().map(|text| self.encode_one(text)).collect()
    }
}

pub(crate) fn normalize(vector: &mut [f32]) {
    let norm = vector.iter().map(|value| value * value).sum::<f32>().sqrt();
    if norm > 0.0 {
        for value in vector {
            *value /= norm;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn custom_weights_and_tokenizer_define_the_index_and_unknown_token() {
        use safetensors::tensor::{serialize, TensorView};
        use tokenizers::models::wordpiece::WordPiece;

        let dir = tempfile::tempdir().unwrap();
        let weights = dir.path().join("model.safetensors");
        let tokens = dir.path().join("tokenizer.json");
        let save_model = |rows: usize, values: &[f32]| {
            let data: Vec<_> = values
                .iter()
                .flat_map(|v| f16::from_f32(*v).to_le_bytes())
                .collect();
            let matrix = TensorView::new(Dtype::F16, vec![rows, 2], &data).unwrap();
            fs::write(&weights, serialize([("embeddings", matrix)], None).unwrap()).unwrap();
        };
        let save_tokens = |name: &str| {
            let model = WordPiece::builder()
                .vocab([("[UNK]".into(), 0), (name.into(), 1)])
                .build()
                .unwrap();
            Tokenizer::new(model).save(&tokens, false).unwrap();
        };
        save_tokens("parser");
        save_model(2, &[1., 0., 0., 1.]);
        let first = StaticEmbedder::load(&weights, &tokens).unwrap();
        let texts = ["parser".into(), "unknown".into()];
        assert_eq!(first.encode(&texts).unwrap(), [[0., 1.], [0., 0.]]);
        let legacy_id = super::super::assets::model_id(
            &fs::read(&weights).unwrap(),
            &fs::read(&tokens).unwrap(),
        );
        assert_ne!(first.id(), legacy_id);
        assert_eq!(
            first.id(),
            StaticEmbedder::load(&weights, &tokens).unwrap().id()
        );
        save_model(2, &[0., 1., 1., 0.]);
        let second = StaticEmbedder::load(&weights, &tokens).unwrap();
        assert_ne!(first.id(), second.id());
        assert_eq!(second.encode(&texts).unwrap()[0], [1., 0.]);
        save_tokens("writer");
        let third = StaticEmbedder::load(&weights, &tokens).unwrap();
        assert_ne!(second.id(), third.id());
        save_model(1, &[1., 0.]);
        assert!(StaticEmbedder::load(&weights, &tokens).is_err());
    }

    #[test]
    fn normalization_produces_unit_vectors_and_keeps_zero_stable() {
        let mut vector = [3.0, 4.0];
        normalize(&mut vector);
        assert!((vector[0] - 0.6).abs() < 0.0001);
        assert!((vector[1] - 0.8).abs() < 0.0001);
        let mut zero = [0.0, 0.0];
        normalize(&mut zero);
        assert_eq!(zero, [0.0, 0.0]);
    }

    #[test]
    fn finite_f16_pooling_preserves_tiny_directions_and_exact_cancellation() {
        use tokenizers::{
            models::wordlevel::WordLevel, pre_tokenizers::whitespace::WhitespaceSplit,
        };

        let tokens = [
            "[UNK]", "big", "negbig", "tiny", "negtiny", "signal", "neutral",
        ];
        let wordlevel = WordLevel::builder()
            .vocab(
                tokens
                    .into_iter()
                    .enumerate()
                    .map(|(id, token)| (token.to_owned(), id as u32))
                    .collect(),
            )
            .unk_token("[UNK]".into())
            .build()
            .unwrap();
        let mut tokenizer = Tokenizer::new(wordlevel);
        tokenizer.with_pre_tokenizer(Some(WhitespaceSplit));
        let tiny = f16::from_bits(1);
        let embedder = StaticEmbedder {
            id: "test".into(),
            unknown: Some(0),
            tokenizer,
            embeddings: vec![
                f16::ZERO,
                f16::ONE,
                -f16::ONE,
                tiny,
                -tiny,
                f16::MIN_POSITIVE,
                f16::ZERO,
            ],
            dimensions: 1,
        };
        for (text, expected) in [
            ("tiny", 1.0),
            ("negtiny", -1.0),
            ("big tiny negbig negtiny", 0.0),
            ("big negbig tiny negtiny", 0.0),
            ("big tiny negbig", 1.0),
            ("big negbig tiny", 1.0),
            ("unknown", 0.0),
        ] {
            assert_eq!(embedder.encode_one(text).unwrap(), [expected], "{text}");
        }
        // A normal F16 row plus 511 zeros has the exactly representable
        // mean 2^-23, with no subtraction or near-cancellation.
        let padded = format!("signal {}", vec!["neutral"; 511].join(" "));
        assert_eq!(embedder.encode_one(&padded).unwrap(), [1.0]);
        let beyond_limit = format!("{} signal", vec!["neutral"; 512].join(" "));
        assert_eq!(embedder.encode_one(&beyond_limit).unwrap(), [0.0]);
    }

    #[test]
    fn loads_and_encodes_the_pinned_model_fixture_when_available() {
        let (Some(model), Some(tokenizer)) = (
            std::env::var_os("SEMBLE_TEST_MODEL"),
            std::env::var_os("SEMBLE_TEST_TOKENIZER"),
        ) else {
            return;
        };
        let model = StaticEmbedder::load(Path::new(&model), Path::new(&tokenizer)).unwrap();
        assert_eq!(model.dimensions(), 256);
        let vectors = model
            .encode(&["parse an HTTP response".into(), "create an invoice".into()])
            .unwrap();
        assert_eq!(vectors.len(), 2);
        assert!(vectors.iter().all(|vector| vector.len() == 256));
        assert!(vectors.iter().all(|vector| {
            let norm = vector.iter().map(|value| value * value).sum::<f32>().sqrt();
            (norm - 1.0).abs() < 0.001
        }));
        assert_ne!(vectors[0], vectors[1]);
    }
}
