use std::{
    fs,
    sync::{atomic::AtomicBool, Arc},
};

use half::f16;
use safetensors::tensor::{serialize, Dtype, TensorView};
use semble_core::{
    source::SnapshotFile, FindRelatedRequest, SearchEngine, SembleConfig, StaticEmbedder,
};
use tokenizers::{models::wordpiece::WordPiece, Tokenizer};

#[test]
fn identical_code_ranks_first_after_vector_rounding() {
    let data = tempfile::tempdir().unwrap();
    let weights = data.path().join("model.safetensors");
    let tokens = data.path().join("tokenizer.json");
    let model = WordPiece::builder()
        .vocab([
            ("[UNK]".to_owned(), 0),
            ("original".to_owned(), 1),
            ("tilted".to_owned(), 2),
            ("opposite".to_owned(), 3),
        ])
        .build()
        .unwrap();
    Tokenizer::new(model).save(&tokens, false).unwrap();
    let bytes = [0.0, 0.0, 1.0, 3.0, 3.0, 7.0, -1.0, -3.0]
        .into_iter()
        .flat_map(|v| f16::from_f32(v).to_le_bytes())
        .collect::<Vec<_>>();
    let tensor = TensorView::new(Dtype::F16, vec![4, 2], &bytes).unwrap();
    fs::write(&weights, serialize([("embeddings", tensor)], None).unwrap()).unwrap();
    let engine = SearchEngine::with_embedder(
        SembleConfig::new(data.path()),
        Arc::new(StaticEmbedder::load(&weights, &tokens).unwrap()),
    );
    let source = tempfile::tempdir().unwrap();
    let files = [
        ("source.sh", "original"),
        ("mirror.sh", "original"),
        ("tilted.sh", "tilted"),
        ("opposite.sh", "opposite"),
        ("unknown.sh", "outofvocabulary"),
    ]
    .map(|(name, body)| {
        fs::write(source.path().join(name), body).unwrap();
        SnapshotFile {
            relative_path: name.into(),
            bytes: body.as_bytes().to_vec(),
        }
    });
    let request = |top_k| FindRelatedRequest {
        repo: source.path().into(),
        file_path: "source.sh".into(),
        line: 1,
        top_k,
        max_snippet_lines: None,
        content: vec![],
    };
    for snapshot in [true, false] {
        let search = |k| {
            if snapshot {
                engine
                    .find_related_snapshot(request(k), &files, &AtomicBool::new(false))
                    .unwrap()
                    .results
            } else {
                engine.find_related(request(k)).unwrap().results
            }
        };
        assert_eq!(search(1)[0].file_path, "mirror.sh");
        let hits = search(4);
        assert_eq!(
            hits.iter()
                .map(|hit| hit.file_path.as_str())
                .collect::<Vec<_>>(),
            ["mirror.sh", "tilted.sh", "unknown.sh", "opposite.sh"]
        );
        assert_eq!(hits[0].score, 1.0);
        assert!(hits[1].score > 0.99 && hits[1].score < 1.0);
        assert_eq!(hits[2].score, 0.0);
        assert_eq!(hits[3].score, -1.0);
    }
}
