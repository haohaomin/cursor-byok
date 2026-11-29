#![allow(dead_code)]
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")] Config(String),
    #[error(transparent)] Io(#[from] std::io::Error),
    #[error(transparent)] Json(#[from] serde_json::Error),
}
pub type Result<T> = std::result::Result<T, Error>;
mod definition { pub struct PluginDefinitionLoader; }
mod manifest {
    #[derive(serde::Deserialize)]
    pub struct PluginManifest { pub id: String, pub name: String }
    impl PluginManifest {
        pub fn validate(&self, _: &std::path::Path) -> crate::Result<()> { Ok(()) }
    }
}
mod builtin { pub fn is_reserved_plugin(_: &str) -> bool { false } }
mod catalog {
    pub async fn load_plugin(path: &std::path::Path, _: &crate::definition::PluginDefinitionLoader, _: &std::path::Path, _: &str) -> crate::Result<()> {
        // Evaluation is stubbed; filesystem prepare/commit/drop below is unmodified upstream code.
        std::fs::read(path.join("main.ts"))?;
        Ok(())
    }
}
mod user_install;
#[cfg(test)] mod tests {
    use super::*;
    use std::{fs, path::Path};
    fn plugin(root: &Path, name: &str, text: &str) -> std::path::PathBuf {
        let source = root.join(name);fs::create_dir_all(&source).unwrap();
        fs::write(source.join("plugin.json"), r#"{"id":"example.user.plugin","name":"User plugin"}"#).unwrap();
        fs::write(source.join("main.ts"),text).unwrap(); source
    }
    async fn pending(installed: &Path, source: &Path) -> user_install::PendingInstall {
        match user_install::prepare(installed, &definition::PluginDefinitionLoader, "1.2.22", source, Path::new("unused-deno"), false).await.unwrap() {
            user_install::PrepareOutcome::Pending(p) => p,
            _ => panic!("unexpected existing plugin"),
        }
    }
    #[tokio::test] async fn prepared_install_must_commit_the_copy_it_validated() {
        let root=tempfile::tempdir().unwrap(); let installed=root.path().join("installed");
        let a=plugin(root.path(),"source-a","validated-a"); let b=plugin(root.path(),"source-b","validated-b");
        let first=pending(&installed,&a).await;
        let _second=pending(&installed,&b).await;
        first.commit().unwrap();
        assert_eq!(fs::read_to_string(installed.join("example.user.plugin/main.ts")).unwrap(),"validated-a");
    }
    #[tokio::test] async fn cancelled_install_must_not_delete_another_prepared_copy() {
        let root=tempfile::tempdir().unwrap(); let installed=root.path().join("installed");
        let a=plugin(root.path(),"source-a","validated-a"); let b=plugin(root.path(),"source-b","validated-b");
        let first=pending(&installed,&a).await;
        let second=pending(&installed,&b).await;
        drop(first);
        second.commit().expect("another pending install still owns its prepared copy");
    }
}
