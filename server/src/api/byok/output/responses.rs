//! A Responses index is a position in our output array, not an upstream tool index.
use super::{json, FinishReason, ModelEvent, Output, Protocol, Value};
use std::ops::Range;

pub(super) enum Item {
    Text(Range<usize>),
    Tool(usize),
}

impl Output {
    pub(super) fn begin_text(&mut self) {
        if !self.text_open {
            self.text_open = true;
            self.text_index = self.items.len();
            self.items
                .push(Item::Text(self.text.len()..self.text.len()));
        }
    }

    fn response_item(&self, id: &str, position: usize) -> Value {
        let partial = self.finish == Some(FinishReason::Length) && position + 1 == self.items.len();
        let status = if partial { "incomplete" } else { "completed" };
        match &self.items[position] {
            Item::Text(range) => {
                json!({"id":message_id(id,position),"type":"message","status":status,
                "role":"assistant","content":[{"type":"output_text","text":&self.text[range.clone()],"annotations":[]}]})
            }
            Item::Tool(index) => {
                let tool = &self.tools[index];
                json!({"type":"function_call","id":format!("fc_{}",tool.id),"call_id":tool.id,
                    "name":tool.name,"arguments":tool.arguments,"status":status})
            }
        }
    }

    pub(super) fn response_json(&self, id: &str, model: &str, usage: Value) -> Value {
        let items = (0..self.items.len())
            .map(|i| self.response_item(id, i))
            .collect::<Vec<_>>();
        let mut body = json!({"id":id,"object":"response","created_at":self.created_at,"status":"completed",
            "model":model,"output":items,"output_text":self.text,"usage":usage});
        if self.finish == Some(FinishReason::Length) {
            body["status"] = json!("incomplete");
            body["incomplete_details"] = json!({"reason":"max_output_tokens"});
        }
        body
    }

    pub(super) fn response_events(
        &self,
        event: &ModelEvent,
        id: &str,
        model: &str,
        text_started: &mut bool,
    ) -> Vec<(&'static str, Value)> {
        let position = self.text_index;
        match event {
            ModelEvent::TextStart if !*text_started => {
                *text_started = true;
                let item_id = message_id(id, position);
                vec![
                    (
                        "response.output_item.added",
                        json!({"type":"response.output_item.added","output_index":position,
                        "item":{"type":"message","id":item_id,"status":"in_progress","role":"assistant","content":[]}}),
                    ),
                    (
                        "response.content_part.added",
                        json!({"type":"response.content_part.added","output_index":position,
                        "item_id":item_id,"content_index":0,"part":{"type":"output_text","text":"","annotations":[]}}),
                    ),
                ]
            }
            ModelEvent::TextDelta(delta) => vec![(
                "response.output_text.delta",
                json!({"type":"response.output_text.delta","delta":delta,"item_id":message_id(id,position),"output_index":position,"content_index":0}),
            )],
            ModelEvent::TextEnd if *text_started => {
                *text_started = false;
                let item = self.response_item(id, position);
                let part = &item["content"][0];
                vec![
                    (
                        "response.output_text.done",
                        json!({"type":"response.output_text.done","item_id":item["id"],"output_index":position,"content_index":0,"text":part["text"]}),
                    ),
                    (
                        "response.content_part.done",
                        json!({"type":"response.content_part.done","item_id":item["id"],"output_index":position,"content_index":0,"part":part}),
                    ),
                    (
                        "response.output_item.done",
                        json!({"type":"response.output_item.done","output_index":position,"item":item}),
                    ),
                ]
            }
            ModelEvent::ToolCallStart {
                index,
                call_id,
                name,
            } => vec![(
                "response.output_item.added",
                json!({"type":"response.output_item.added","output_index":self.tools[index].position,
                    "item":{"type":"function_call","id":format!("fc_{call_id}"),"call_id":call_id,"name":name,"arguments":"","status":"in_progress"}}),
            )],
            ModelEvent::ToolCallArgumentsDelta { index, delta } => {
                let Some(tool) = self.tools.get(index) else {
                    return Vec::new();
                };
                vec![(
                    "response.function_call_arguments.delta",
                    json!({"type":"response.function_call_arguments.delta",
                    "item_id":format!("fc_{}",tool.id),"output_index":tool.position,"delta":delta}),
                )]
            }
            ModelEvent::ToolCallEnd { index } => {
                let Some(tool) = self.tools.get(index) else {
                    return Vec::new();
                };
                let item = self.response_item(id, tool.position);
                vec![
                    (
                        "response.function_call_arguments.done",
                        json!({"type":"response.function_call_arguments.done","item_id":item["id"],
                        "output_index":tool.position,"arguments":tool.arguments}),
                    ),
                    (
                        "response.output_item.done",
                        json!({"type":"response.output_item.done","output_index":tool.position,"item":item}),
                    ),
                ]
            }
            ModelEvent::Done(reason) => {
                let kind = if *reason == FinishReason::Length {
                    "response.incomplete"
                } else {
                    "response.completed"
                };
                vec![(
                    kind,
                    json!({"type":kind,"response":self.json(Protocol::Responses,id,model)}),
                )]
            }
            _ => Vec::new(),
        }
    }
}

fn message_id(id: &str, position: usize) -> String {
    format!("msg_{id}_{position}")
}
