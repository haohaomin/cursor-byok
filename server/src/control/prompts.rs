//! The prompt editor exposes bundled defaults and bounded persisted overrides.
use std::collections::BTreeMap;

use axum::{extract::State, Json};
use serde::Serialize;

use super::ControlService;
use crate::{
    cursor::prompting::{CursorPromptSettings, Mode, PromptAssets, MAX_PROMPT_DOCUMENT_BYTES},
    Result,
};

#[derive(Serialize)]
pub struct CursorPromptView {
    settings: CursorPromptSettings,
    defaults: BTreeMap<Mode, String>,
    max_document_bytes: usize,
}

impl CursorPromptView {
    fn new(settings: CursorPromptSettings) -> Result<Self> {
        let assets = PromptAssets::embedded()?;
        Ok(Self {
            settings,
            defaults: Mode::ALL
                .into_iter()
                .map(|mode| (mode, assets.mode(mode).prompt.clone()))
                .collect(),
            max_document_bytes: MAX_PROMPT_DOCUMENT_BYTES,
        })
    }
}

pub async fn get(State(service): State<ControlService>) -> Result<Json<CursorPromptView>> {
    Ok(Json(CursorPromptView::new(
        service.cursor_prompt_settings().await?,
    )?))
}

pub async fn update(
    State(service): State<ControlService>,
    Json(settings): Json<CursorPromptSettings>,
) -> Result<Json<CursorPromptView>> {
    Ok(Json(CursorPromptView::new(
        service.set_cursor_prompt_settings(settings).await?,
    )?))
}
