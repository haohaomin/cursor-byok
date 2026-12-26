//! Preserve native block order without duplicating canonical text or tool inputs.
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::model::{normalize_tool_call_id, ProviderReplayState, ToolCallContent};

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(super) enum Block {
    Thinking { thinking: String, signature: String },
    RedactedThinking { data: String },
    // Local references. Only canonical content can supply text and tool calls.
    TextSpan { bytes: usize },
    Call { id: String },
}

impl Block {
    fn valid(&self) -> bool {
        match self {
            Self::Thinking { signature, .. } => !signature.trim().is_empty(),
            Self::RedactedThinking { data } => !data.trim().is_empty(),
            Self::TextSpan { bytes } => *bytes > 0,
            Self::Call { id } => !id.is_empty(),
        }
    }
}

pub(super) fn state(blocks: BTreeMap<usize, Block>) -> Option<ProviderReplayState> {
    let mut blocks: Vec<_> = blocks.into_values().filter(Block::valid).collect();
    // The ordinary suffix (one text block, then calls) is already implicit.
    while matches!(blocks.last(), Some(Block::Call { .. })) {
        blocks.pop();
    }
    if matches!(blocks.last(), Some(Block::TextSpan { .. })) {
        blocks.pop();
    }
    (!blocks.is_empty()).then(|| ProviderReplayState {
        provider_kind: "anthropic".into(),
        value: json!({"blocks": blocks}),
    })
}

pub(super) fn content(
    state: Option<&ProviderReplayState>,
    mut text: &str,
    calls: &[ToolCallContent],
) -> Vec<Value> {
    let mut output = Vec::new();
    let mut calls = calls.iter().peekable();
    let blocks = state
        .filter(|state| state.provider_kind == "anthropic")
        .and_then(|state| state.value.get("blocks"))
        .and_then(Value::as_array);
    if let Some(blocks) = blocks {
        for block in blocks
            .iter()
            .filter_map(|b| Block::deserialize(b).ok())
            .filter(Block::valid)
        {
            match block {
                Block::Thinking { .. } | Block::RedactedThinking { .. } => {
                    output.push(json!(block))
                }
                Block::TextSpan { bytes } => {
                    if let Some((part, rest)) = text.split_at_checked(bytes) {
                        output.push(json!({"type":"text","text":part}));
                        text = rest;
                    }
                }
                Block::Call { mut id } => {
                    // The checkpoint refers to the original ID. Only the
                    // outgoing call may already carry its bounded provider ID.
                    if calls.peek().is_some_and(|call| call.call_id != id) {
                        normalize_tool_call_id(&mut id);
                    }
                    if let Some(call) = calls.next_if(|call| call.call_id == id) {
                        output.push(tool_use(call));
                    }
                }
            }
        }
    }
    if !text.is_empty() {
        output.push(json!({"type":"text","text":text}));
    }
    output.extend(calls.map(tool_use));
    output
}

fn tool_use(call: &ToolCallContent) -> Value {
    json!({"type":"tool_use","id":call.call_id,"name":call.name,"input":call.arguments})
}

#[test]
fn interleaved_call_references_follow_provider_id_normalization() {
    use crate::model::{
        normalize_provider_tool_call_ids, ProjectedContent, ProjectedMessage, Role,
    };

    let prefix = "字".repeat(22);
    let id = format!("{prefix}a");
    let replay = state(BTreeMap::from([
        (
            0,
            Block::Call {
                id: format!("{prefix}b"),
            },
        ),
        (1, Block::TextSpan { bytes: 1 }),
        (2, Block::Call { id: id.clone() }),
        (3, Block::RedactedThinking { data: id.clone() }),
    ]));
    let mut history = [ProjectedMessage {
        message_id: "assistant".into(),
        role: Role::Assistant,
        content: ProjectedContent::Assistant {
            text: "a".into(),
            thinking: String::new(),
            replay_state: replay.clone(),
            calls: vec![ToolCallContent {
                index: 0,
                call_id: id.clone(),
                name: "Read".into(),
                arguments: json!({"path":id}),
            }],
        },
    }];
    for projected in [false, true] {
        if projected {
            normalize_provider_tool_call_ids(&mut history);
        }
        let ProjectedContent::Assistant {
            text,
            replay_state,
            calls,
            ..
        } = &history[0].content
        else {
            unreachable!()
        };
        assert_eq!(calls[0].call_id != id, projected);
        assert_eq!(
            content(replay_state.as_ref(), text, calls),
            [
                json!({"type":"text","text":"a"}),
                json!({"type":"tool_use","id":calls[0].call_id,"name":"Read","input":{"path":id}}),
                json!({"type":"redacted_thinking","data":id}),
            ]
        );
        assert_eq!(replay_state, &replay);
    }
}
