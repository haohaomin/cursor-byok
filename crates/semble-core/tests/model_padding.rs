use half::f16;
use safetensors::tensor::{serialize, Dtype, TensorView};
use semble_core::{Embedder, StaticEmbedder};
use std::fs;
use tokenizers::{
    models::wordpiece::WordPiece, PaddingDirection, PaddingParams, PaddingStrategy, Tokenizer,
};

#[test]
fn static_model_pools_only_real_tokens_even_if_the_saved_tokenizer_pads() {
    let root = tempfile::tempdir().unwrap();
    let weights = root.path().join("model.safetensors");
    let tokens = root.path().join("tokenizer.json");
    let bytes = [0.0, 0.0, 0.0, 1.0, 1.0, 0.0]
        .into_iter()
        .flat_map(|x| f16::from_f32(x).to_le_bytes())
        .collect::<Vec<_>>();
    let matrix = TensorView::new(Dtype::F16, vec![3, 2], &bytes).unwrap();
    fs::write(&weights, serialize([("embeddings", matrix)], None).unwrap()).unwrap();
    let wp = WordPiece::builder()
        .vocab([
            ("[UNK]".into(), 0),
            ("[PAD]".into(), 1),
            ("signal".into(), 2),
        ])
        .build()
        .unwrap();
    for (name, padding) in [
        ("disabled", None),
        (
            "fixed right",
            Some((PaddingStrategy::Fixed(4), PaddingDirection::Right, None)),
        ),
        (
            "fixed left beyond token cap",
            Some((PaddingStrategy::Fixed(513), PaddingDirection::Left, None)),
        ),
        (
            "round up a single input",
            Some((
                PaddingStrategy::BatchLongest,
                PaddingDirection::Right,
                Some(8),
            )),
        ),
    ] {
        let mut tokenizer = Tokenizer::new(wp.clone());
        tokenizer.with_padding(padding.map(|(strategy, direction, pad_to_multiple_of)| {
            PaddingParams {
                strategy,
                direction,
                pad_to_multiple_of,
                pad_id: 1,
                ..PaddingParams::default()
            }
        }));
        tokenizer.save(&tokens, false).unwrap();
        let model = StaticEmbedder::load(&weights, &tokens).unwrap();
        let encoded = model
            .encode(&["signal".into(), "unknown".into(), "[PAD]".into()])
            .unwrap();
        // A PAD ID in the real input still represents its own token.
        assert_eq!(encoded, [[1.0, 0.0], [0.0, 0.0], [0.0, 1.0]], "{name}");
    }
}
