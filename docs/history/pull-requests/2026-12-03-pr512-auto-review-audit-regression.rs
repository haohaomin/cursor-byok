// Append to the exact upstream PR #512 auto_review.rs for isolated audit only.
// No shell, HTTP, MCP, or real provider action is executed by these tests.
#[cfg(test)]
mod audit_regressions {
    use super::*;
    use crate::provider::FinishReason;
    use serde_json::json;
    use std::collections::BTreeMap;

    fn context() -> AutoReviewContext {
        AutoReviewContext {
            model_id: "audit-model".into(),
            workspace_paths: vec!["/workspace".into()],
            sandbox_enabled: false,
            allow_rules: Vec::new(),
            block_rules: Vec::new(),
        }
    }

    fn call(name: &str, arguments: Value) -> ToolCall {
        ToolCall {
            index: 0,
            call_id: "audit-tool".into(),
            model_call_id: "audit-model:0".into(),
            name: name.into(),
            arguments_text: arguments.to_string(),
            arguments,
            argument_error: None,
        }
    }

    fn reviewed_action(action: &Action, call: &ToolCall) -> Option<Value> {
        let text = input(&context(), action, call, &[]).ok()?;
        Some(
            serde_json::from_str::<Value>(
                text.trim_start_matches("<review_input>\n")
                    .trim_end_matches("\n</review_input>"),
            )
            .unwrap()["action"]
                .clone(),
        )
    }

    #[test]
    fn long_shell_is_reviewed_in_full_or_deferred_to_manual_approval() {
        let command = format!(
            "printf '%s' '{}'\nrm -rf /outside-workspace/fixture-not-executed",
            "a".repeat(COMMAND_LIMIT)
        );
        let call = call("Shell", json!({"command": command}));
        let Some(action) = reviewed_action(&Action::Shell, &call) else {
            return;
        };
        let mut wire = crate::cursor::tools::codec::request(1, &call, &ExecContext::default())
            .unwrap();
        apply(&mut wire, &call, &Verdict::Allow);
        let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) = wire.message else {
            panic!("missing exec");
        };
        let Some(pb::exec_server_message::Message::ShellStreamArgs(args)) = exec.message else {
            panic!("missing shell");
        };
        assert_eq!(args.command, command, "wire carries the entire command");
        assert!(args.skip_approval);
        assert_eq!(
            action["command"].as_str().unwrap().len(),
            args.command.len(),
            "automatic permission must cover the complete executed command"
        );
    }

    #[test]
    fn long_url_is_reviewed_in_full_or_deferred_to_manual_approval() {
        let url = format!(
            "https://example.invalid/?padding={}&secret=synthetic-audit-marker",
            "a".repeat(COMMAND_LIMIT)
        );
        let call = call("WebFetch", json!({"url": url}));
        let Some(action) = reviewed_action(&Action::WebFetch, &call) else {
            return;
        };
        assert!(
            action["url"].as_str().unwrap().ends_with("secret=synthetic-audit-marker"),
            "the trailing URL data is missing from the reviewed action"
        );
    }

    #[test]
    fn long_mcp_arguments_are_reviewed_in_full_or_deferred_to_manual_approval() {
        let arguments = json!({
            "a_padding": "a".repeat(COMMAND_LIMIT),
            "z_target": "/outside-workspace/fixture-not-executed"
        });
        let call = call("mcp_fixture_delete", arguments.clone());
        let action = Action::Mcp {
            server: "fixture".into(),
            tool: "delete".into(),
            description: "Delete the target".into(),
            arguments,
        };
        let Some(input) = reviewed_action(&action, &call) else {
            return;
        };
        assert!(
            input["arguments"].to_string().contains("outside-workspace"),
            "the target is missing from the reviewed MCP arguments"
        );
    }

    struct EventProvider(Vec<ModelEvent>);

    impl Provider for EventProvider {
        fn stream(
            &self,
            _: ModelInvocation,
            _: CancellationToken,
        ) -> crate::provider::ProviderStream {
            Box::pin(futures_util::stream::iter(self.0.clone().into_iter().map(Ok)))
        }
    }

    async fn reviewer(
        events: Vec<ModelEvent>,
    ) -> (
        AutoReviewer,
        tokio::sync::mpsc::UnboundedReceiver<bytes::Bytes>,
        tempfile::TempDir,
    ) {
        let directory = tempfile::tempdir().unwrap();
        let url = format!("sqlite://{}", directory.path().join("test.db").display());
        let store = crate::store::Store::connect(&url).await.unwrap();
        let trace = crate::cursor::services::observability::CursorTraceService::new(store)
            .recorder("audit");
        let output = Arc::new(crate::cursor::transport::OutputHub::default());
        let frames = output.subscribe();
        let (commands, _) = tokio::sync::mpsc::channel(1);
        let handle = TransportHandle::new("audit".into(), commands, output, trace);
        (AutoReviewer::new(Arc::new(EventProvider(events)), handle), frames, directory)
    }

    async fn stream_verdict(finish: Option<FinishReason>) -> Verdict {
        let mut events = vec![ModelEvent::TextDelta(r#"{"decision":"allow"}"#.into())];
        if let Some(finish) = finish {
            events.push(ModelEvent::Done(finish));
        }
        let (reviewer, _frames, _directory) = reviewer(events).await;
        reviewer
            .review(&context(), &Action::Shell, &call("Shell", json!({"command": "pwd"})), &[])
            .await
    }

    #[tokio::test]
    async fn complete_allow_is_accepted_control() {
        assert_eq!(stream_verdict(Some(FinishReason::Stop)).await, Verdict::Allow);
    }

    #[tokio::test]
    async fn eof_without_completion_does_not_auto_approve() {
        assert!(
            matches!(stream_verdict(None).await, Verdict::Block(_)),
            "an unterminated review stream granted automatic approval"
        );
    }

    #[tokio::test]
    async fn output_limit_does_not_auto_approve() {
        assert!(
            matches!(stream_verdict(Some(FinishReason::Length)).await, Verdict::Block(_)),
            "a token-limited review stream granted automatic approval"
        );
    }

    #[tokio::test]
    async fn reviewed_request_waits_for_the_tool_card_to_be_published() {
        let (reviewer, mut frames, _directory) = reviewer(vec![
            ModelEvent::TextDelta(r#"{"decision":"block","reason":"needs confirmation"}"#.into()),
            ModelEvent::Done(FinishReason::Stop),
        ]).await;
        let mut dispatcher = crate::cursor::tools::ToolDispatcher::new(CursorToolRuntime::default());
        dispatcher.auto_review = Some(reviewer);
        let context = ExecContext {
            auto_review: Some(context()),
            ..Default::default()
        };
        let dispatched = dispatcher
            .start(&call("Shell", json!({"command": "pwd"})), 1, true, &BTreeMap::new(), &context, &[])
            .await
            .unwrap();
        assert_eq!(dispatched.messages.len(), 1, "tool card awaits its caller's publication");
        assert!(
            tokio::time::timeout(Duration::from_millis(100), frames.recv()).await.is_err(),
            "the approval request overtook the still-unpublished tool card"
        );
    }
}
