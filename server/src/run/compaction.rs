//! Decides when to compact context and validates the rebuilt conversation.

mod batches;
pub(super) use batches::{
    instruction_tokens, output_tokens, transcript_tokens, Batches, DEFAULT_CONTEXT_WINDOW,
    TRUST_INSTRUCTION,
};

use std::{collections::HashSet, path::Path};

use crate::model::{
    context_usage_digest, estimate_context_tokens, estimate_projected_messages_tokens,
    CanonicalMessage, ContextUsageAnchor, PreparedRun, ProjectedMessage,
};

/// Fraction of the context window kept free, as a divisor: 10 = 10%.
///
/// The estimate runs behind the provider: the anchor is what the provider
/// charged for the *previous* call, and the next request re-sends request
/// context and carries provider-side overhead the message-tail estimate does
/// not model. A real conversation measured 948K estimated against 1,017,628
/// actual, a 7% shortfall that landed it over a 1M window while the check said
/// there was room. A proportional reserve absorbs that drift and scales with
/// the model: a 200K window keeps 20K free and a 1M window keeps 100K.
const CONTEXT_RESERVE_DIVISOR: u64 = 10;
pub(super) const INSTRUCTIONS: &str = "Summarize the conversation for the next model turn. Preserve goals, constraints, decisions, files, commands, errors, results, and unfinished work. Do not call tools. Return only the concise durable summary.";

pub(super) fn instructions(
    path: Option<&Path>,
    model: &crate::model::ModelSpec,
) -> crate::Result<String> {
    crate::config::render_compaction_prompt(
        path,
        INSTRUCTIONS,
        model.display_name.as_deref().unwrap_or(&model.model_id),
    )
}

/// Usable prompt budget: the window minus the proportional reserve.
pub(super) fn context_budget(context_window: u64) -> u64 {
    context_window.saturating_sub(context_window / CONTEXT_RESERVE_DIVISOR)
}

pub(super) fn input_budget(prepared: &PreparedRun, reserve: Option<u64>) -> Option<u64> {
    prepared.model.context_window_tokens.map(|window| {
        let reserved = reserve.unwrap_or(window / CONTEXT_RESERVE_DIVISOR);
        window
            .saturating_sub(reserved)
            .saturating_sub(prepared.model.max_output_tokens.unwrap_or(0))
    })
}

/// An explicit reserve that leaves no input space is a configuration error,
/// never a reason to skip preflight and send an oversized request.
pub(super) fn validate_reserve(prepared: &PreparedRun, reserve: Option<u64>) -> crate::Result<()> {
    if let (Some(window), Some(reserve)) = (prepared.model.context_window_tokens, reserve) {
        let output = prepared.model.max_output_tokens.unwrap_or(0);
        if reserve >= window || output >= window - reserve {
            return Err(crate::Error::Config(format!(
                "automatic compaction reserve {reserve} tokens plus model output {output} tokens leaves no input space in the {window}-token context window; reduce the reserve or restore automatic mode"
            )));
        }
    }
    Ok(())
}

/// Only input rejections can justify replacing history. A quota or
/// authentication failure may echo an unrelated context error in its text.
pub(super) fn context_rejected(failure: &super::RunFailure) -> bool {
    use super::RunFailure;
    use crate::provider::failure::FailureKind;
    match failure {
        RunFailure::Upstream(error) => error.kind == FailureKind::ContextOverflow,
        RunFailure::Provider(message) => crate::provider::failure::is_context_overflow(message),
        _ => false,
    }
}

pub(super) fn estimated_tokens(
    prepared: &PreparedRun,
    projected_messages: &[ProjectedMessage],
    anchor: Option<ContextUsageAnchor>,
    run: &crate::model::ModelRunState,
) -> u64 {
    anchor
        .filter(|anchor| {
            projected_messages
                .get(..anchor.message_count)
                .is_some_and(|prefix| {
                    context_usage_digest(&prepared.prompt, &prepared.model, prefix)
                        .and_then(|digest| {
                            crate::model::context_usage_source_digest(
                                digest,
                                run.binding().as_ref().map(|binding| &binding.model),
                            )
                        })
                        .is_ok_and(|digest| digest == anchor.request_digest)
                })
        })
        .map(|anchor| {
            anchor
                .context_input_tokens
                .saturating_add(estimate_projected_messages_tokens(
                    &projected_messages[anchor.message_count..],
                ))
        })
        .unwrap_or_else(|| {
            estimate_context_tokens(
                &run.budget_prompt(
                    &prepared.prompt,
                    &prepared.model,
                    crate::model::estimate_text_tokens,
                ),
                projected_messages,
            )
        })
}

pub(super) fn compaction_estimate(
    prepared: &PreparedRun,
    projected_messages: &[ProjectedMessage],
    anchor: Option<ContextUsageAnchor>,
    run: &crate::model::ModelRunState,
    reserve: Option<u64>,
) -> Option<u64> {
    let budget = input_budget(prepared, reserve)?;
    let estimated = estimated_tokens(prepared, projected_messages, anchor, run);
    (estimated > budget).then_some(estimated)
}

#[cfg(test)]
pub(super) fn should_compact(
    prepared: &PreparedRun,
    projected_messages: &[ProjectedMessage],
    anchor: Option<ContextUsageAnchor>,
) -> bool {
    compaction_estimate(
        prepared,
        projected_messages,
        anchor,
        &Default::default(),
        None,
    )
    .is_some()
}

pub(super) fn validate_compacted(
    prepared: &PreparedRun,
    projected_messages: &[ProjectedMessage],
    run: &crate::model::ModelRunState,
    reserve: Option<u64>,
) -> std::result::Result<u64, String> {
    let estimated = estimate_context_tokens(
        &run.budget_prompt(
            &prepared.prompt,
            &prepared.model,
            crate::model::estimate_text_tokens,
        ),
        projected_messages,
    );
    let Some(budget) = input_budget(prepared, reserve) else {
        return Ok(estimated);
    };
    if estimated <= budget {
        return Ok(estimated);
    }
    Err(format!(
        "context overflow after compaction: estimated input {estimated} tokens exceeds budget {budget} tokens"
    ))
}

pub(super) struct Partition {
    pub history: Vec<CanonicalMessage>,
    pub context: Option<CanonicalMessage>,
    pub current: Vec<CanonicalMessage>,
}

pub(super) fn partition(messages: &[CanonicalMessage], initial: &[CanonicalMessage]) -> Partition {
    use crate::model::{is_context, Origin, Role};
    let initial_ids = initial
        .iter()
        .map(|m| m.message_id.as_str())
        .collect::<HashSet<_>>();
    let latest_context = messages.iter().rposition(is_context);
    // A live correction can arrive after tool settlement, immediately before
    // preflight or a provider refusal. It has no answer yet. Keep the entire
    // consecutive input group, not just the Run's original request.
    let unanswered = messages
        .iter()
        .rposition(|m| m.role != Role::User || m.is_summary())
        .map_or(0, |index| index + 1);
    let mut partition = Partition {
        history: Vec::new(),
        context: None,
        current: Vec::new(),
    };
    for (index, message) in messages.iter().enumerate() {
        if initial_ids.contains(message.message_id.as_str()) {
            // Never restore a startup context superseded during this Run.
            if !is_context(message) || Some(index) == latest_context {
                partition.current.push(message.clone());
            }
        } else if Some(index) == latest_context {
            partition.context = Some(message.clone());
        } else if index >= unanswered && message.origin == Origin::Runtime {
            partition.current.push(message.clone());
        } else {
            partition.history.push(message.clone());
        }
    }
    partition
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{
        project_messages, CheckpointId, ConversationId, ModelSpec, Origin, PromptSpec, Role,
        RunAction, RunId, RunKind,
    };

    fn input(event_id: &str) -> CanonicalMessage {
        let mut message = CanonicalMessage::text(
            format!("runtime:{event_id}"),
            Role::User,
            Origin::Runtime,
            event_id,
        );
        message.runtime_event_id = Some(event_id.to_owned());
        message
    }

    #[test]
    fn repeated_compaction_summarizes_only_the_old_digest_before_unanswered_inputs() {
        let messages = [
            input("summary:auto:run:1"),
            input("cursor:user:start:digest"),
            input("user-message:correction"),
            input("inject-context:final"),
        ];
        let resumed = partition(&messages, &[]);
        assert_eq!(resumed.history, messages[..1]);
        assert_eq!(resumed.current, messages[1..]);
        assert!(resumed.context.is_none());

        let first_run = partition(&messages, &messages[1..2]);
        assert_eq!(first_run.history, resumed.history);
        assert_eq!(first_run.current, resumed.current);
        assert!(partition(&messages[1..], &[]).history.is_empty());
    }

    #[test]
    fn compaction_keeps_new_input_after_answer_without_replaying_old_corrections() {
        let messages = [
            input("user-message:earlier"),
            CanonicalMessage::text("answer", Role::Assistant, Origin::Assistant, "done"),
            input("user-message:later"),
            input("background-completed:worker"),
        ];
        let selected = partition(&messages, &[]);
        assert_eq!(selected.history, messages[..2]);
        assert_eq!(selected.current, messages[2..]);
    }

    #[test]
    fn custom_instructions_trigger_compaction_and_invalidate_old_usage() {
        let mut request = prepared(2000);
        let history = project_messages(&[CanonicalMessage::text(
            "user",
            Role::User,
            Origin::Runtime,
            "hello",
        )])
        .unwrap();
        let anchor = ContextUsageAnchor {
            request_digest: context_usage_digest(&request.prompt, &request.model, &history)
                .unwrap(),
            message_count: history.len(),
            context_input_tokens: 100,
        };
        assert!(!should_compact(&request, &history, Some(anchor)));
        request.model.system_prompt = Some(crate::model::SystemPromptConfig {
            enabled: true,
            text: "x".repeat(10000),
            ..Default::default()
        });
        assert!(
            should_compact(&request, &history, Some(anchor)),
            "old usage must not hide the new prompt"
        );
        assert!(
            validate_compacted(&request, &history, &Default::default(), None).is_err(),
            "the same prompt must fit after summarization"
        );
        request.model.system_prompt.as_mut().unwrap().enabled = false;
        assert!(!should_compact(&request, &history, None));
    }

    fn prepared(context_window_tokens: u64) -> PreparedRun {
        let mut model = ModelSpec::new("model");
        model.context_window_tokens = Some(context_window_tokens);
        PreparedRun {
            run_id: RunId::new("run"),
            cursor_request_id: None,
            conversation_id: ConversationId::new("conversation"),
            kind: RunKind::Root,
            model,
            prompt: PromptSpec {
                instructions: String::new(),
                tools: Vec::new(),
            },
            initial_messages: Vec::new(),
            action: RunAction::Start,
            base_checkpoint_id: CheckpointId(1),
        }
    }

    #[test]
    fn compaction_instructions_reload_and_fall_back_to_embedded_prompt() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("compaction.md");
        let model = ModelSpec::new("test-model");

        assert_eq!(instructions(Some(&path), &model).unwrap(), INSTRUCTIONS);
        assert!(!path.exists());
        std::fs::write(&path, "custom summary").unwrap();
        assert_eq!(instructions(Some(&path), &model).unwrap(), "custom summary");
        std::fs::write(&path, "custom {{FAKE_MODEL_NAME}} summary").unwrap();
        assert_eq!(
            instructions(Some(&path), &model).unwrap(),
            "custom test-model summary"
        );
        std::fs::write(&path, "\n  ").unwrap();
        assert_eq!(instructions(Some(&path), &model).unwrap(), INSTRUCTIONS);
    }

    #[test]
    fn automatic_compaction_uses_proportional_reserve_for_every_action() {
        let messages = vec![CanonicalMessage::text(
            "user",
            Role::User,
            Origin::Runtime,
            "x".repeat(40_000),
        )];
        let projected = project_messages(&messages).unwrap();
        let estimated = estimate_context_tokens(&prepared(1).prompt, &projected);
        // Smallest multiple-of-ten window whose 90% budget covers the estimate.
        let window = estimated.div_ceil(9) * 10;
        let mut prepared = prepared(window);
        assert!(context_budget(window) >= estimated);
        assert!(context_budget(window - 10) < estimated);

        assert!(!should_compact(&prepared, &projected, None));
        prepared.model.context_window_tokens = Some(window - 10);
        assert!(should_compact(&prepared, &projected, None));

        prepared.action = RunAction::Resume {
            pending_tool_round: None,
        };
        assert!(should_compact(&prepared, &projected, None));
    }

    #[test]
    fn the_reserve_leaves_room_for_the_estimate_to_run_behind() {
        // Reproduces a conversation that wedged itself against a 1M window.
        // The anchor said 947,797 tokens, so a fixed 10K reserve found room
        // and let the request through. Anthropic counted 1,017,628 and
        // refused it, and every retry repeated the same arithmetic.
        let messages = vec![CanonicalMessage::text(
            "user",
            Role::User,
            Origin::Runtime,
            "hello",
        )];
        let projected = project_messages(&messages).unwrap();
        let anchor = ContextUsageAnchor {
            request_digest: context_usage_digest(
                &prepared(1_000_000).prompt,
                &prepared(1_000_000).model,
                &projected,
            )
            .unwrap(),
            context_input_tokens: 947_797,
            message_count: 1,
        };
        assert!(should_compact(
            &prepared(1_000_000),
            &projected,
            Some(anchor)
        ));
    }

    #[test]
    fn the_reserve_scales_with_the_window() {
        assert_eq!(context_budget(200_000), 180_000);
        assert_eq!(context_budget(1_000_000), 900_000);
        assert_eq!(context_budget(0), 0);
        assert_eq!(context_budget(1), 1);
    }

    #[test]
    fn ordinary_calls_reserve_configured_output_in_addition_to_estimation_margin() {
        let mut request = prepared(100_000);
        request.model.max_output_tokens = Some(60_000);
        let projected = project_messages(&[CanonicalMessage::text(
            "history",
            Role::User,
            Origin::Runtime,
            "x".repeat(140_000),
        )])
        .unwrap();
        let estimated = estimate_context_tokens(&request.prompt, &projected);
        assert!(estimated > 30_000 && estimated < 90_000);
        assert_eq!(input_budget(&request, None), Some(30_000));
        assert!(should_compact(&request, &projected, None));
        assert!(validate_compacted(&request, &projected, &Default::default(), None).is_err());
    }

    #[test]
    fn output_reserve_saturates_and_unknown_windows_remain_unknown() {
        let mut request = prepared(100_000);
        assert_eq!(input_budget(&request, None), Some(90_000));
        for output in [90_000, 100_000, u64::MAX] {
            request.model.max_output_tokens = Some(output);
            assert_eq!(input_budget(&request, None), Some(0));
        }
        request.model.context_window_tokens = None;
        assert_eq!(input_budget(&request, None), None);
    }

    #[test]
    fn structured_overflow_compacts_without_cooling_or_overriding_transport_errors() {
        use crate::provider::failure::{failover_kind, stream_error, FailureKind};
        for code in [
            "context_length_exceeded",
            "model_context_window_exceeded",
            "model_max_prompt_tokens_exceeded",
        ] {
            for status in [None, Some(400), Some(413), Some(422)] {
                let error = stream_error(
                    status,
                    Some(code),
                    Some("invalid_request_error"),
                    "rejected".into(),
                    None,
                );
                assert_eq!(failover_kind(&error), None);
                assert!(context_rejected(&error.into()));
            }
        }
        for (status, expected) in [
            (401, FailureKind::Authorization),
            (429, FailureKind::RateLimit),
            (503, FailureKind::Transient),
        ] {
            let error = stream_error(
                Some(status),
                Some("context_length_exceeded"),
                None,
                "prompt is too long".into(),
                None,
            );
            assert_eq!(failover_kind(&error), Some(expected));
            assert!(!context_rejected(&error.into()));
        }
    }

    #[test]
    fn validation_echo_is_not_evidence_of_context_overflow() {
        use crate::provider::failure::{stream_error, ProviderFailure};
        use crate::run::RunFailure;
        for (status, message) in [
            (
                400,
                r#"HTTP 400: {"error":{"message":"invalid schema","param":"tools.0.context_length_exceeded"}}"#,
            ),
            (
                422,
                r#"{"detail":[{"msg":"not a string","input":{"text":"prompt is too long"}}]}"#,
            ),
            (
                400,
                r#"{"error":{"message":"bad value","input":"context window exceeded"}}"#,
            ),
            (
                422,
                r#"{"error":{"message":"1 validation error: not a string [input_value='context_length_exceeded']"}}"#,
            ),
            (
                404,
                r#"{"error":{"code":"context_length_exceeded","message":"prompt is too long"}}"#,
            ),
        ] {
            let failure = ProviderFailure::http(status, message.into(), None);
            assert!(
                !context_rejected(&RunFailure::Upstream(failure)),
                "{message}"
            );
        }
        for status in [None, Some(400), Some(422)] {
            for message in [
                "OpenAI Chat error: 213 validation errors:\n {'msg': 'not a string', 'input': 'context_length_exceeded'}",
                "1 validation error for Input\n  Not a string [input_value='context window exceeded', input_type=str]",
            ] {
                let failure = stream_error(
                    status,
                    None,
                    Some("invalid_request_error"),
                    message.into(),
                    None,
                );
                assert!(!context_rejected(&failure.into()), "{message}");
            }
        }
    }

    #[test]
    fn provider_refusals_that_mean_the_prompt_did_not_fit_are_recognized() {
        use crate::provider::failure::is_context_overflow;
        assert!(is_context_overflow(
            r#"HTTP 413: {"error":{"code":"CONTEXT_LENGTH_EXCEEDED","message":"rejected"}}"#
        ));
        assert!(is_context_overflow(
            r#"{"detail":[{"msg":"prompt is too long","input":"..."}]}"#
        ));
        assert!(is_context_overflow(
            "provider error: Anthropic 400 Bad Request: {\"type\":\"error\",\"error\":\
             {\"type\":\"invalid_request_error\",\"message\":\"prompt is too long: \
             1017628 tokens > 1000000 maximum\"}}"
        ));
        assert!(is_context_overflow("model_context_window_exceeded"));
        assert!(is_context_overflow("model_max_prompt_tokens_exceeded"));
        assert!(is_context_overflow("context_length_exceeded"));
        assert!(is_context_overflow(
            "This model's maximum context length is 128000 tokens"
        ));

        // Unrelated failures must not trigger a compaction, which would
        // destroy history to fix something compaction cannot fix.
        assert!(!is_context_overflow("401 Unauthorized: invalid api key"));
        assert!(!is_context_overflow("429 Too Many Requests"));
        assert!(!is_context_overflow(
            "This model does not support assistant message prefill"
        ));
    }

    #[test]
    fn provider_usage_anchor_only_estimates_messages_added_after_last_request() {
        let messages = vec![
            CanonicalMessage::text("old", Role::User, Origin::Runtime, "x".repeat(400_000)),
            CanonicalMessage::text("new", Role::User, Origin::Runtime, "short follow-up"),
        ];
        let projected = project_messages(&messages).unwrap();
        let anchor = ContextUsageAnchor {
            request_digest: context_usage_digest(
                &prepared(200_000).prompt,
                &prepared(200_000).model,
                &projected[..1],
            )
            .unwrap(),
            context_input_tokens: 103_904,
            message_count: 1,
        };
        let expected = 103_904 + estimate_projected_messages_tokens(&projected[1..]);

        assert_eq!(
            estimated_tokens(
                &prepared(200_000),
                &projected,
                Some(anchor),
                &Default::default()
            ),
            expected
        );
        assert!(!should_compact(
            &prepared(200_000),
            &projected,
            Some(anchor)
        ));
    }

    #[test]
    fn provider_usage_anchor_triggers_after_new_messages_cross_budget() {
        let messages = vec![
            CanonicalMessage::text("old", Role::User, Origin::Runtime, "old"),
            CanonicalMessage::text("new", Role::User, Origin::Runtime, "x".repeat(80_000)),
        ];
        let projected = project_messages(&messages).unwrap();

        assert!(should_compact(
            &prepared(200_000),
            &projected,
            Some(ContextUsageAnchor {
                request_digest: context_usage_digest(
                    &prepared(200_000).prompt,
                    &prepared(200_000).model,
                    &projected[..1]
                )
                .unwrap(),
                context_input_tokens: 180_000,
                message_count: 1,
            })
        ));
    }

    #[test]
    fn missing_anchor_uses_full_fallback() {
        let messages = vec![CanonicalMessage::text(
            "user",
            Role::User,
            Origin::Runtime,
            "x".repeat(40_000),
        )];
        let projected = project_messages(&messages).unwrap();
        let prepared = prepared(200_000);

        assert_eq!(
            estimated_tokens(&prepared, &projected, None, &Default::default()),
            estimate_context_tokens(&prepared.prompt, &projected)
        );
    }

    #[test]
    fn usage_requires_the_same_model_prompt_and_history_prefix() {
        let messages = vec![CanonicalMessage::text(
            "old",
            Role::User,
            Origin::Runtime,
            "small history",
        )];
        let mut projected = project_messages(&messages).unwrap();
        let mut request = prepared(100_000);
        let anchor = ContextUsageAnchor {
            context_input_tokens: 95_000,
            message_count: projected.len(),
            request_digest: context_usage_digest(&request.prompt, &request.model, &projected)
                .unwrap(),
        };
        assert!(should_compact(&request, &projected, Some(anchor)));
        projected[0].message_id = "hydrated-local-id".into();
        assert!(
            should_compact(&request, &projected, Some(anchor)),
            "hydration IDs do not change the request"
        );

        let original = request.clone();
        request.model.model_id = "other-model".into();
        assert!(!should_compact(&request, &projected, Some(anchor)));
        request = original.clone();
        request.prompt.instructions.push_str("changed instructions");
        assert!(!should_compact(&request, &projected, Some(anchor)));
        request = original;
        projected[0].role = Role::Assistant;
        assert!(!should_compact(&request, &projected, Some(anchor)));
        projected[0] = project_messages(&[CanonicalMessage::text(
            "new",
            Role::User,
            Origin::Runtime,
            "replacement summary",
        )])
        .unwrap()
        .remove(0);
        assert!(
            !should_compact(&request, &projected, Some(anchor)),
            "same message count is not proof of the same history"
        );
    }

    #[test]
    fn invalid_anchor_message_count_uses_full_fallback() {
        let messages = vec![CanonicalMessage::text(
            "user",
            Role::User,
            Origin::Runtime,
            "x".repeat(40_000),
        )];
        let projected = project_messages(&messages).unwrap();
        let expected = estimate_context_tokens(&prepared(200_000).prompt, &projected);

        assert_eq!(
            estimated_tokens(
                &prepared(200_000),
                &projected,
                Some(ContextUsageAnchor {
                    request_digest: [0; 32],
                    context_input_tokens: 1,
                    message_count: 2,
                }),
                &Default::default(),
            ),
            expected
        );
    }

    #[test]
    fn group_usage_anchor_is_reused_only_for_the_same_serving_model() {
        let mut request = prepared(200_000);
        request.model.model_id = "alias:group".into();
        let history = project_messages(&[CanonicalMessage::text(
            "user",
            Role::User,
            Origin::Runtime,
            "short input",
        )])
        .unwrap();
        let primary = crate::model::ModelSpec::new("primary");
        let backup = crate::model::ModelSpec::new("backup");
        let anchor = ContextUsageAnchor {
            context_input_tokens: 190_000,
            message_count: history.len(),
            request_digest: crate::model::context_usage_source_digest(
                context_usage_digest(&request.prompt, &request.model, &history).unwrap(),
                Some(&primary),
            )
            .unwrap(),
        };
        let bound = |model| {
            let run = crate::model::ModelRunState::default();
            run.bind(crate::model::ModelBinding {
                alias_id: "alias:group".into(),
                target_id: "target".into(),
                model,
            })
            .unwrap();
            run
        };
        assert!(
            compaction_estimate(&request, &history, Some(anchor), &bound(primary), None).is_some()
        );
        assert!(
            compaction_estimate(&request, &history, Some(anchor), &bound(backup), None).is_none()
        );
        // A new Run has not selected a source. It must not attribute the old
        // provider's measured usage to whichever candidate will answer next.
        assert!(
            compaction_estimate(&request, &history, Some(anchor), &Default::default(), None)
                .is_none()
        );
    }

    #[test]
    fn compacted_history_is_validated_against_the_same_budget() {
        let messages = vec![CanonicalMessage::text(
            "user",
            Role::User,
            Origin::Runtime,
            "x".repeat(40_000),
        )];
        let projected = project_messages(&messages).unwrap();
        let estimated = estimate_context_tokens(&prepared(1).prompt, &projected);
        let window = estimated.div_ceil(9) * 10;
        assert!(context_budget(window) >= estimated);
        assert!(context_budget(window - 10) < estimated);

        assert_eq!(
            validate_compacted(&prepared(window), &projected, &Default::default(), None),
            Ok(estimated)
        );
        assert!(validate_compacted(
            &prepared(window - 10),
            &projected,
            &Default::default(),
            None
        )
        .unwrap_err()
        .contains("context overflow after compaction"));
    }
}
