//! Model ownership for one Run, shared by its tool rounds and retries only.
use parking_lot::Mutex;

use super::ModelSpec;
use crate::{Error, Result};

#[derive(Clone, Debug, PartialEq)]
pub struct ModelBinding {
    pub alias_id: String,
    pub target_id: String,
    /// The resolved source, not the group's mutable display name or budget.
    pub model: ModelSpec,
}

#[derive(Debug, Default)]
pub struct ModelRunState {
    binding: Mutex<Option<ModelBinding>>,
    pub(crate) group: tokio::sync::OnceCell<ResolvedModelGroup>,
    /// In-memory transport resources belong to this Run, never its checkpoint.
    pub(crate) transports: Mutex<axum::http::Extensions>,
}

#[derive(Clone, Debug)]
pub(crate) struct ResolvedModelGroup {
    pub model: ModelSpec,
    pub targets: Vec<ResolvedModelTarget>,
}

#[derive(Clone, Debug)]
pub(crate) struct ResolvedModelTarget {
    pub target_id: String,
    pub model: ModelSpec,
}

impl ModelRunState {
    /// Before a group selects a source, reserve enough input for every candidate.
    /// This prompt is for budgeting only; actual dispatch uses the chosen model.
    pub(crate) fn budget_prompt(
        &self,
        prompt: &super::PromptSpec,
        model: &ModelSpec,
        estimate: impl Fn(&str) -> u64,
    ) -> super::PromptSpec {
        let instructions = if let Some(binding) = self.binding() {
            binding
                .model
                .instructions(&prompt.instructions)
                .into_owned()
        } else if let Some(group) = self.group.get() {
            group
                .targets
                .iter()
                .map(|target| target.model.instructions(&prompt.instructions).into_owned())
                .max_by_key(|instructions| estimate(instructions))
                .unwrap_or_else(|| model.instructions(&prompt.instructions).into_owned())
        } else {
            model.instructions(&prompt.instructions).into_owned()
        };
        super::PromptSpec {
            instructions,
            tools: prompt.tools.clone(),
        }
    }

    /// A silent summary observes the parent's selected source, but cannot
    /// commit a source for a foreground answer that has not started yet.
    pub(crate) fn auxiliary(&self) -> Self {
        Self {
            binding: Mutex::new(self.binding()),
            transports: Mutex::default(),
            group: match self.group.get() {
                Some(group) => tokio::sync::OnceCell::new_with(Some(group.clone())),
                None => tokio::sync::OnceCell::new(),
            },
        }
    }
    pub fn binding(&self) -> Option<ModelBinding> {
        self.binding.lock().clone()
    }

    /// Called before exposing the first content/tool event. Once any model has
    /// answered, no tool round, retry, or late invocation may replace it.
    pub fn bind(&self, selected: ModelBinding) -> Result<()> {
        let mut binding = self.binding.lock();
        match &*binding {
            None => *binding = Some(selected),
            Some(current) if *current == selected => {}
            Some(_) => {
                return Err(Error::Provider(
                    "a Run cannot switch models after output".into(),
                ))
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn budget_uses_the_largest_candidate_for_its_estimator_until_selection() {
        let mut ascii = ModelSpec::new("ascii");
        ascii.system_prompt = Some(super::super::SystemPromptConfig {
            enabled: true,
            text: "x".repeat(2000),
            ..Default::default()
        });
        let mut chinese = ModelSpec::new("chinese");
        chinese.system_prompt = Some(super::super::SystemPromptConfig {
            enabled: true,
            text: "中".repeat(1000),
            ..Default::default()
        });
        let model = ModelSpec::new("alias:test");
        let run = ModelRunState::default();
        run.group
            .set(ResolvedModelGroup {
                model: model.clone(),
                targets: vec![
                    ResolvedModelTarget {
                        target_id: "ascii".into(),
                        model: ascii.clone(),
                    },
                    ResolvedModelTarget {
                        target_id: "chinese".into(),
                        model: chinese.clone(),
                    },
                ],
            })
            .unwrap();
        let prompt = super::super::PromptSpec {
            instructions: "builtin".into(),
            tools: vec![],
        };
        assert_eq!(
            run.budget_prompt(&prompt, &model, super::super::estimate_text_tokens)
                .instructions,
            ascii.instructions("builtin")
        );
        let conservative = |text: &str| {
            super::super::estimate_text_tokens(text)
                + text.bytes().filter(|b| !b.is_ascii()).count() as u64
        };
        assert_eq!(
            run.budget_prompt(&prompt, &model, conservative)
                .instructions,
            chinese.instructions("builtin")
        );
        run.bind(ModelBinding {
            alias_id: "alias:test".into(),
            target_id: "ascii".into(),
            model: ascii.clone(),
        })
        .unwrap();
        assert_eq!(
            run.budget_prompt(&prompt, &model, conservative)
                .instructions,
            ascii.instructions("builtin")
        );
        assert_eq!(
            run.auxiliary().budget_prompt(&prompt, &model, conservative),
            run.budget_prompt(&prompt, &model, conservative)
        );
    }

    fn binding(model: &str) -> ModelBinding {
        ModelBinding {
            alias_id: "alias:test".into(),
            target_id: model.into(),
            model: ModelSpec::new(model),
        }
    }

    #[test]
    fn late_old_run_cannot_reset_new_run_and_new_tool_round_keeps_binding() {
        let old_run = std::sync::Arc::new(ModelRunState::default());
        let new_run = std::sync::Arc::new(ModelRunState::default());
        let first_round = super::super::ModelCallState::for_run(new_run.clone());
        first_round.run.bind(binding("primary")).unwrap();
        // Reproduce the previously unsafe timing: the old Run resumes after
        // the replacement has emitted. It can only mutate its own object.
        old_run.bind(binding("backup")).unwrap();
        drop(old_run);
        let second_round = super::super::ModelCallState::for_run(new_run);
        assert_eq!(second_round.run.binding(), Some(binding("primary")));
        assert!(second_round.run.bind(binding("backup")).is_err());
    }

    #[test]
    fn candidate_call_states_keep_separate_accounts_and_share_only_run_binding() {
        let call = super::super::ModelCallState::default();
        let a = call.candidate("a", std::time::Duration::from_secs(10));
        let b = call.candidate("b", std::time::Duration::from_secs(10));
        assert!(std::sync::Arc::ptr_eq(
            &a,
            &call.candidate("a", std::time::Duration::from_secs(10))
        ));
        assert!(!std::sync::Arc::ptr_eq(&a, &b));
        assert!(std::sync::Arc::ptr_eq(&a.run, &b.run));
        *a.resource.lock() = Some(super::super::ResourceBinding {
            scope: "provider-a/accounts".into(),
            id: "account-a".into(),
            selection_revision: "1".into(),
            auto_switch: true,
            emitted: true,
            tried: vec![],
        });
        assert!(b.resource.lock().is_none());
        assert!(call
            .candidate("a", std::time::Duration::from_secs(10))
            .resource
            .lock()
            .is_some());
    }
}
