//! Compare canonical wire history with the last completed response before chaining.
use serde_json::{json, Value};

#[derive(Default)]
pub(super) struct Continuation {
    pub id: Option<String>,
    input: Vec<Value>,
    options: Value,
}

fn options(body: &Value) -> Value {
    let mut options = body.clone();
    if let Some(object) = options.as_object_mut() {
        object.remove("input");
        object.remove("stream");
    }
    options
}

impl Continuation {
    pub fn frame(&self, body: &Value) -> Value {
        let mut frame = body.clone();
        let object = frame.as_object_mut().expect("Responses body is an object");
        object.remove("stream");
        object.remove("background");
        object.insert("type".into(), json!("response.create"));
        if let (Some(id), Some(input)) = (&self.id, body["input"].as_array()) {
            if options(body) == self.options && input.starts_with(&self.input) {
                object.insert("previous_response_id".into(), json!(id));
                object.insert("input".into(), json!(&input[self.input.len()..]));
            }
        }
        frame
    }

    pub fn completed(body: &Value, response: &Value) -> Self {
        let Some(id) = response
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
        else {
            return Self::default();
        };
        let Some(input) = expected_input(body, response) else {
            return Self::default();
        };
        Self {
            id: Some(id.into()),
            input,
            options: options(body),
        }
    }
}

/// Use the same ordering and projection as canonical assistant history. Unknown
/// native output cannot be assumed equivalent: the next call sends full history.
fn expected_input(body: &Value, response: &Value) -> Option<Vec<Value>> {
    let mut input = body.get("input")?.as_array()?.clone();
    let mut text = String::new();
    let mut calls = Vec::new();
    for item in response.get("output")?.as_array()? {
        match item.get("type")?.as_str()? {
            "reasoning" => input.push(super::response_reasoning_input(item).ok()?),
            "message" => {
                for part in item.get("content")?.as_array()? {
                    if part.get("type")?.as_str()? != "output_text" {
                        return None;
                    }
                    text.push_str(part.get("text")?.as_str()?);
                }
            }
            "function_call" => {
                let arguments: Value =
                    serde_json::from_str(item.get("arguments")?.as_str()?).ok()?;
                calls.push(json!({"type":"function_call","call_id":item.get("call_id")?.as_str()?,
                    "name":item.get("name")?.as_str()?,"arguments":serde_json::to_string(&arguments).ok()?}));
            }
            _ => return None,
        }
    }
    if !text.is_empty() {
        input.push(json!({"type":"message","role":"assistant","content":[{"type":"output_text","text":text}]}));
    }
    input.extend(calls);
    Some(input)
}
