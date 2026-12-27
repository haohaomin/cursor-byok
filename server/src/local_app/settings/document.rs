//! Edit only the top-level proxy properties. Keep unrelated JSONC source intact.
use std::{collections::BTreeMap, fs, ops::Range, path::Path};

use jsonc_parser::{
    ast, common::Ranged, parse_to_ast, tokens::Token, CollectOptions, CommentCollectionStrategy,
    ParseOptions,
};
use serde_json::Value;

use crate::{local_app::ProfileFile, Error, Result};

use super::{KEYS, NO_PROXY_KEY};

pub(super) struct Document {
    source: String,
    target: ProfileFile,
    open: usize,
    fields: Vec<Field>,
    has_comments: bool,
    pub values: BTreeMap<String, Value>,
}

struct Field {
    key: String,
    property: Range<usize>,
    value: Range<usize>,
    comma: Option<usize>,
}

fn load(path: &Path) -> Result<(ProfileFile, String)> {
    let target = crate::local_app::profile_file(path)?;
    let text = if target.entry.is_some() {
        fs::read_to_string(&target.path)?
    } else {
        String::new()
    };
    Ok((target, text))
}

impl Document {
    pub fn existed(&self) -> bool {
        self.target.entry.is_some()
    }

    pub fn read(path: &Path) -> Result<Self> {
        let (target, source) = load(path)?;
        let original = source.strip_prefix('\u{feff}').unwrap_or(&source);
        let offset = source.len() - original.len();
        let parsed = parse_to_ast(
            original,
            &CollectOptions {
                tokens: true,
                comments: CommentCollectionStrategy::AsTokens,
            },
            &ParseOptions {
                allow_missing_commas: false,
                ..Default::default()
            },
        )
        .map_err(|error| Error::Config(format!("parse Cursor settings JSONC: {error}")))?;
        let tokens = parsed.tokens.unwrap_or_default();
        let has_comments = tokens
            .iter()
            .any(|t| matches!(t.token, Token::CommentLine(_) | Token::CommentBlock(_)));
        let mut values = BTreeMap::new();
        let mut fields = Vec::new();
        let object = match parsed.value {
            Some(ast::Value::Object(object)) => object,
            None => {
                return Ok(Self {
                    open: source.len(),
                    source,
                    target,
                    fields,
                    values,
                    has_comments,
                })
            }
            _ => {
                return Err(Error::Config(
                    "Cursor settings must be a JSON object".into(),
                ))
            }
        };
        let open = object.start() + offset;
        let mut previous = open + 1;
        for prop in object.properties {
            let start = prop.start() + offset;
            let end = prop.end() + offset;
            let comma = tokens[tokens.partition_point(|t| t.start() < prop.end())..]
                .iter()
                .find(|t| !matches!(t.token, Token::CommentLine(_) | Token::CommentBlock(_)))
                .filter(|t| matches!(t.token, Token::Comma))
                .map(|t| t.start() + offset);
            let key = prop.name.into_string();
            fields.push(Field {
                key: key.clone(),
                property: (if source[previous..start].trim().is_empty() {
                    previous
                } else {
                    start
                })..end,
                value: prop.value.start() + offset..prop.value.end() + offset,
                comma,
            });
            previous = comma.map_or(end, |c| c + 1);
            if values.insert(key.clone(), prop.value.into()).is_some()
                && (KEYS.contains(&key.as_str()) || key == NO_PROXY_KEY)
            {
                return Err(Error::Config(format!("duplicate Cursor setting: {key}")));
            }
        }
        Ok(Self {
            source,
            target,
            open,
            fields,
            values,
            has_comments,
        })
    }

    fn render(&self, desired: &BTreeMap<String, Value>) -> Result<String> {
        let mut text = self.source.clone();
        let nl = if text.contains("\r\n") { "\r\n" } else { "\n" };
        if self.open == text.len() {
            if self.has_comments {
                text.push_str(nl);
            }
            text.push_str(&serde_json::to_string_pretty(desired)?.replace('\n', nl));
            text.push_str(nl);
            return Ok(text);
        }
        // Work backwards so the parser's byte positions stay valid. A comma
        // inside a string, a nested object, or a comment is never a separator.
        let last = self
            .fields
            .iter()
            .rposition(|field| desired.contains_key(&field.key));
        let trailing = self
            .fields
            .last()
            .is_some_and(|field| field.comma.is_some());
        for (index, field) in self.fields.iter().enumerate().rev() {
            let next = desired.get(&field.key);
            if let Some(comma) = field.comma {
                if next.is_none() || (last == Some(index) && !trailing) {
                    text.remove(comma);
                }
            }
            match next {
                None => text.replace_range(field.property.clone(), ""),
                Some(value) if self.values.get(&field.key) != next => {
                    text.replace_range(field.value.clone(), &serde_json::to_string(value)?);
                }
                _ => {}
            }
        }
        let indent = if self.source[self.open + 1..].starts_with(['\r', '\n']) {
            format!("{nl}  ")
        } else {
            String::new()
        };
        let mut inserted = Vec::new();
        for (key, value) in desired {
            if !self.values.contains_key(key) {
                inserted.push(format!(
                    "{indent}{}: {}",
                    serde_json::to_string(key)?,
                    serde_json::to_string(value)?
                ));
            }
        }
        if !inserted.is_empty() {
            let mut block = inserted.join(",");
            if last.is_some() {
                block.push(',');
            }
            text.insert_str(self.open + 1, &block);
        }
        Ok(text)
    }

    pub fn save(
        &self,
        path: &Path,
        desired: &BTreeMap<String, Value>,
        remove_empty: bool,
    ) -> Result<()> {
        // A user may have replaced a generated document with an empty one.
        if self.values == *desired {
            return Ok(());
        }
        // Only remove a regular file when clearing our last remaining keys.
        let remove = remove_empty
            && desired.is_empty()
            && !self.has_comments
            && self.target.entry.is_some_and(|entry| entry.is_file());
        let text = self.render(desired)?;
        // Cursor can save a fresh document while we prepare the backup.
        let (current, source) = load(path)?;
        if current != self.target || source != self.source {
            return Err(Error::Config(
                "Cursor settings changed during takeover. Retry with the saved file.".into(),
            ));
        }
        if remove {
            fs::remove_file(&current.path)?;
        } else {
            crate::local_app::write_private_file(&current.path, text.as_bytes())?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(unix)]
    fn retargeted_link_with_identical_contents_does_not_accept_a_stale_save() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        for name in ["first", "second"] {
            fs::write(dir.path().join(name), "{}").unwrap();
        }
        std::os::unix::fs::symlink("first", &path).unwrap();
        let doc = Document::read(&path).unwrap();
        fs::remove_file(&path).unwrap();
        std::os::unix::fs::symlink("second", &path).unwrap();
        let desired = BTreeMap::from([("http.proxy".into(), Value::from("http://127.0.0.1:4321"))]);
        assert!(doc.save(&path, &desired, false).is_err());
        assert!(path.is_symlink());
        for name in ["first", "second"] {
            assert_eq!(fs::read_to_string(dir.path().join(name)).unwrap(), "{}");
        }
    }

    #[test]
    #[cfg(any(unix, windows))]
    fn changing_the_profile_directory_cannot_redirect_a_save_or_removal() {
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("profile");
        let path = link.join("User/settings.json");
        let original = r#"{"http.proxy":"http://127.0.0.1:4321"}"#;
        for name in ["first", "second"] {
            let user = dir.path().join(name).join("User");
            fs::create_dir_all(&user).unwrap();
            fs::write(user.join("settings.json"), original).unwrap();
        }
        let point_to = |name: &str| {
            #[cfg(unix)]
            std::os::unix::fs::symlink(name, &link).unwrap();
            #[cfg(windows)]
            assert!(std::process::Command::new("cmd.exe")
                .args(["/D", "/C", "mklink", "/J"])
                .arg(&link)
                .arg(dir.path().join(name))
                .output()
                .unwrap()
                .status
                .success());
        };
        point_to("first");
        let doc = Document::read(&path).unwrap();
        let missing_path = link.join("empty/settings.json");
        let missing = Document::read(&missing_path).unwrap();
        #[cfg(unix)]
        fs::remove_file(&link).unwrap();
        #[cfg(windows)]
        fs::remove_dir(&link).unwrap();
        point_to("second");
        assert!(missing.save(&missing_path, &doc.values, false).is_err());
        assert!(!missing_path.exists());
        for remove in [false, true] {
            assert!(doc.save(&path, &BTreeMap::new(), remove).is_err());
            for name in ["first", "second"] {
                let file = dir.path().join(name).join("User/settings.json");
                assert_eq!(fs::read_to_string(file).unwrap(), original);
            }
        }
    }

    #[test]
    fn later_edits_are_not_overwritten_or_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        fs::write(&path, r#"{"http.proxy":"http://127.0.0.1:4321"}"#).unwrap();
        let doc = Document::read(&path).unwrap();
        let latest = r#"{"editor.fontSize":22}"#;
        fs::write(&path, latest).unwrap();
        for remove in [false, true] {
            assert!(doc.save(&path, &BTreeMap::new(), remove).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), latest);
        }
    }

    #[test]
    fn clearing_insertions_roundtrips_compact_and_empty_objects() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        for original in [
            "{}",
            r#"{"z":1,"a":2}"#,
            "\u{feff}{\"nested\":{\"x\":true}}",
            "{ /* note */ }",
        ] {
            fs::write(&path, original).unwrap();
            let before = Document::read(&path).unwrap();
            let mut next = before.values.clone();
            next.insert("http.proxy".into(), Value::from("http://127.0.0.1:4321"));
            before.save(&path, &next, false).unwrap();
            let after = Document::read(&path).unwrap();
            assert_eq!(after.values, next);
            after.save(&path, &before.values, false).unwrap();
            assert_eq!(fs::read_to_string(&path).unwrap(), original);
        }
    }
}
