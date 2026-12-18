//! A confirmed import is bound to the same bytes as its preview.
use std::{
    collections::VecDeque,
    path::PathBuf,
    time::{Duration, Instant},
};

use parking_lot::Mutex;
use serde::Serialize;
use uuid::Uuid;

use crate::{config, model::ModelType, Error, Result};

use super::ControlService;

const PREVIEW_TTL: Duration = Duration::from_secs(10 * 60);
const MAX_PREVIEWS: usize = 32;

pub(super) struct LegacyModelImport {
    source: PathBuf,
    tickets: Mutex<VecDeque<PendingPreview>>,
}

struct PendingPreview {
    ticket: Uuid,
    issued_at: Instant,
    fingerprint: [u8; 32],
}

impl LegacyModelImport {
    pub(super) fn new(source: PathBuf) -> Self {
        Self {
            source,
            tickets: Mutex::new(VecDeque::new()),
        }
    }

    fn issue(&self, fingerprint: [u8; 32]) -> String {
        let mut tickets = self.tickets.lock();
        tickets.retain(|preview| preview.issued_at.elapsed() < PREVIEW_TTL);
        if tickets.len() >= MAX_PREVIEWS {
            tickets.pop_front();
        }
        let ticket = Uuid::new_v4();
        tickets.push_back(PendingPreview {
            ticket,
            issued_at: Instant::now(),
            fingerprint,
        });
        ticket.to_string()
    }

    fn take(&self, ticket: &str, now: Instant) -> Option<[u8; 32]> {
        let ticket = Uuid::parse_str(ticket).ok()?;
        let mut tickets = self.tickets.lock();
        tickets.retain(|preview| now.saturating_duration_since(preview.issued_at) < PREVIEW_TTL);
        let index = tickets
            .iter()
            .position(|preview| preview.ticket == ticket)?;
        tickets.remove(index).map(|preview| preview.fingerprint)
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct LegacyModelImportResult {
    pub imported: usize,
    pub skipped: usize,
    pub total: usize,
}

#[derive(Clone, Serialize)]
pub struct LegacyModelImportPreview {
    pub preview_ticket: String,
    pub source: String,
    pub total: usize,
    pub new_models: usize,
    pub existing_models: usize,
    pub models: Vec<LegacyModelImportPreviewItem>,
}

#[derive(Clone, Serialize)]
pub struct LegacyModelImportPreviewItem {
    pub row_id: usize,
    pub display_name: String,
    pub model_id: String,
    #[serde(rename = "type")]
    pub model_type: ModelType,
    pub existing: bool,
}

impl ControlService {
    pub async fn preview_v0049_models(&self) -> Result<LegacyModelImportPreview> {
        let (plan, fingerprint) = self
            .store
            .preview_v0049_model_snapshot(&self.legacy_import.source)
            .await
            .map_err(safe_legacy_import_error)?;
        let total = plan.models.len();
        let existing_models = plan.models.iter().filter(|model| model.existing).count();
        Ok(LegacyModelImportPreview {
            preview_ticket: self.legacy_import.issue(fingerprint),
            source: config::v0049_config_label(),
            total,
            new_models: total - existing_models,
            existing_models,
            models: plan
                .models
                .into_iter()
                .enumerate()
                .map(|(row_id, model)| LegacyModelImportPreviewItem {
                    row_id,
                    display_name: model.input.display_name,
                    model_id: model.input.model_id,
                    model_type: model.input.model_type,
                    existing: model.existing,
                })
                .collect(),
        })
    }

    pub async fn import_v0049_models(&self) -> Result<LegacyModelImportResult> {
        let outcome = self
            .store
            .import_v0049_model_config(&self.legacy_import.source)
            .await
            .map_err(safe_legacy_import_error)?;
        Ok(LegacyModelImportResult {
            imported: outcome.imported,
            skipped: outcome.skipped,
            total: outcome.total,
        })
    }

    pub async fn confirm_v0049_models(
        &self,
        ticket: &str,
    ) -> Result<Option<LegacyModelImportResult>> {
        let Some(fingerprint) = self.legacy_import.take(ticket, Instant::now()) else {
            return Ok(None);
        };
        let outcome = self
            .store
            .import_v0049_model_snapshot(&self.legacy_import.source, fingerprint)
            .await
            .map_err(safe_legacy_import_error)?;
        Ok(outcome.map(|outcome| LegacyModelImportResult {
            imported: outcome.imported,
            skipped: outcome.skipped,
            total: outcome.total,
        }))
    }
}

// The control error renderer logs its messages. Never pass it legacy file
// contents, parsed field values or the resolved local path.
fn safe_legacy_import_error(error: Error) -> Error {
    match error {
        Error::Config(_) | Error::Io(_) | Error::Json(_) => Error::Config(
            "could not read the v0.0.49 configuration; check that it exists and is valid".into(),
        ),
        _ => Error::Store("could not process the legacy model configuration".into()),
    }
}

#[cfg(test)]
mod tests;
