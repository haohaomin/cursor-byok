//! Corruption-resistant bincode snapshot loading and atomic replacement.

use std::{fs, io::Write, path::Path};

use crate::{
    index::{IndexSnapshot, LoadedIndex},
    Error, Result,
};

pub fn load_snapshot(path: &Path) -> Result<Option<IndexSnapshot>> {
    let Some(snapshot) = load::<IndexSnapshot>(path)? else {
        return Ok(None);
    };
    snapshot.validate()?;
    Ok(Some(snapshot))
}

pub fn save_snapshot(path: &Path, snapshot: &IndexSnapshot) -> Result<()> {
    snapshot.validate()?;
    save(path, snapshot)
}

pub fn load_runtime(path: &Path) -> Result<Option<LoadedIndex>> {
    let Some(runtime) = load::<LoadedIndex>(path)? else {
        return Ok(None);
    };
    runtime.validate()?;
    Ok(Some(runtime))
}

pub fn save_runtime(path: &Path, runtime: &LoadedIndex) -> Result<()> {
    runtime.validate()?;
    save(path, runtime)
}

fn load<T>(path: &Path) -> Result<Option<T>>
where
    T: serde::de::DeserializeOwned,
{
    if !path.exists() {
        return Ok(None);
    }
    let bytes = fs::read(path).map_err(|error| Error::io(path, error))?;
    let (value, consumed): (T, usize) =
        bincode::serde::decode_from_slice(&bytes, bincode::config::standard())
            .map_err(|error| Error::CorruptIndex(error.to_string()))?;
    if consumed != bytes.len() {
        return Err(Error::CorruptIndex("cache has trailing bytes".into()));
    }
    Ok(Some(value))
}

fn save<T>(path: &Path, value: &T) -> Result<()>
where
    T: serde::Serialize,
{
    let parent = path
        .parent()
        .ok_or_else(|| Error::InvalidRequest("snapshot path has no parent".into()))?;
    fs::create_dir_all(parent).map_err(|error| Error::io(parent, error))?;
    let bytes = bincode::serde::encode_to_vec(value, bincode::config::standard())
        .map_err(|error| Error::Serialization(error.to_string()))?;
    let mut file =
        tempfile::NamedTempFile::new_in(parent).map_err(|error| Error::io(parent, error))?;
    file.write_all(&bytes)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|error| Error::io(file.path(), error))?;
    // keep() clears the Windows temporary attribute. Unlike tempfile's
    // MoveFileExW, std::fs::rename can replace a file with open readers.
    let staged = file
        .into_temp_path()
        .keep()
        .map_err(|error| Error::io(path, error.error))?;
    if let Err(error) = fs::rename(&staged, path) {
        let _ = fs::remove_file(staged);
        return Err(Error::io(path, error));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::{
        config::INDEX_FORMAT_VERSION, index::IndexedFile, source::FileStamp, Chunk, ContentType,
    };

    use super::*;

    fn snapshot() -> IndexSnapshot {
        IndexSnapshot {
            format_version: INDEX_FORMAT_VERSION,
            source_identity: "source".into(),
            model_id: "test-model".into(),
            dimensions: 2,
            desired_chunk_bytes: 128,
            content: vec![ContentType::Code],
            files: vec![IndexedFile {
                path: "src/lib.rs".into(),
                stamp: FileStamp {
                    modified_ns: 1,
                    size: 4,
                },
                content_type: ContentType::Code,
                chunks: vec![Chunk {
                    file_path: "src/lib.rs".into(),
                    start_line: 1,
                    end_line: 1,
                    language: Some("rust".into()),
                    content: "code".into(),
                }],
                definitions: Vec::new(),
                lexical_documents: vec![crate::index::lexical_document("code")],
                vectors: vec![127, 0],
            }],
        }
    }

    #[test]
    fn snapshots_round_trip_and_reject_trailing_corruption() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("nested/index.bin");
        save_snapshot(&path, &snapshot()).unwrap();
        let loaded = load_snapshot(&path).unwrap().unwrap();
        assert!(loaded.files[0].chunks[0].content.is_empty());
        let mut bytes = fs::read(&path).unwrap();
        bytes.push(0xff);
        fs::write(&path, bytes).unwrap();
        assert!(matches!(load_snapshot(&path), Err(Error::CorruptIndex(_))));
    }

    #[test]
    fn a_reader_can_finish_using_the_previous_snapshot_after_replacement() {
        use std::io::Read;

        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("index.bin");
        let mut index = snapshot();
        save_snapshot(&path, &index).unwrap();
        let original = fs::read(&path).unwrap();
        let mut reader = fs::File::open(&path).unwrap();

        index.source_identity = "updated".into();
        save_snapshot(&path, &index).unwrap();
        let mut bytes = Vec::new();
        reader.read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, original);
        assert_eq!(
            load_snapshot(&path).unwrap().unwrap().source_identity,
            "updated"
        );
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn published_snapshots_remain_readable_during_replacement() {
        use std::sync::{
            atomic::{AtomicBool, Ordering},
            Barrier,
        };

        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("index.bin");
        let first = snapshot();
        let mut second = first.clone();
        second.source_identity = "updated".into();
        save_snapshot(&path, &first).unwrap();
        let ready = Barrier::new(2);
        let done = AtomicBool::new(false);
        std::thread::scope(|scope| {
            let reader = scope.spawn(|| {
                ready.wait();
                let mut missing = 0;
                loop {
                    match load_snapshot(&path) {
                        Ok(Some(value)) => assert!(matches!(
                            value.source_identity.as_str(),
                            "source" | "updated"
                        )),
                        Ok(None) => missing += 1,
                        Err(Error::Io { source, .. })
                            if source.kind() == std::io::ErrorKind::NotFound =>
                        {
                            missing += 1
                        }
                        Err(error) => panic!("could not read published snapshot: {error}"),
                    }
                    if done.load(Ordering::Acquire) {
                        return missing;
                    }
                }
            });
            ready.wait();
            let writes = (0..128)
                .try_for_each(|i| save_snapshot(&path, if i % 2 == 0 { &first } else { &second }));
            done.store(true, Ordering::Release);
            writes.unwrap();
            assert_eq!(reader.join().unwrap(), 0, "published snapshot disappeared");
        });
        assert_eq!(
            load_snapshot(&path).unwrap().unwrap().source_identity,
            "updated"
        );
    }

    #[test]
    fn failed_replacement_discards_staging_without_removing_the_destination() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("index.bin");
        fs::create_dir(&path).unwrap();
        fs::write(path.join("keep"), b"original").unwrap();

        assert!(save_snapshot(&path, &snapshot()).is_err());
        assert_eq!(fs::read(path.join("keep")).unwrap(), b"original");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn runtime_indexes_round_trip() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("nested/runtime.bin");
        let runtime = LoadedIndex::from_snapshot(snapshot()).unwrap();
        save_runtime(&path, &runtime).unwrap();
        let loaded = load_runtime(&path).unwrap().unwrap();
        assert_eq!(loaded.chunks.len(), 1);
        assert_eq!(loaded.vectors, vec![127, 0]);
        assert!(loaded
            .lexical
            .exact_symbol("missing", &loaded.chunks, 1)
            .is_empty());
    }
}
