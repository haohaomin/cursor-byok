use super::*;
use base64::Engine;
use cursor_server::model::ContentPart;

const PIXEL: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQCusAAAGeAQFCP5H+AAAAAElFTkSuQmCC";

#[tokio::test]
async fn messages_keeps_image_tool_results() {
    check_tool_output("/byok/v1/messages").await;
}

#[tokio::test]
async fn responses_keeps_image_tool_results() {
    check_tool_output("/byok/v1/responses").await;
}

async fn check_tool_output(path: &str) {
    let (router, provider, store, _directory) = setup().await;
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();
    let messages = path.ends_with("/messages");
    let image = if messages {
        json!({"type":"image", "source":{"type":"base64","media_type":"image/png","data":PIXEL}})
    } else {
        json!({"type":"input_image","image_url":format!("data:image/png;base64,{PIXEL}")})
    };
    let block = |s: &str| json!({"type": if messages {"text"} else {"input_text"}, "text":s});
    let text = |s: &str| ContentPart::Text { text: s.into() };
    let pixel = ContentPart::Image {
        mime_type: "image/png".into(),
        data: base64::engine::general_purpose::STANDARD
            .decode(PIXEL)
            .unwrap(),
    };
    for (content, fallback, parts) in [
        (
            json!([block("before"), image, block("after")]),
            "before\nafter",
            vec![text("before"), pixel.clone(), text("after")],
        ),
        (json!([image]), "", vec![pixel]),
        (json!("plain"), "plain", vec![]),
        (json!([block("one"), block("two")]), "one\ntwo", vec![]),
    ] {
        let body = if messages {
            json!({"model":"work/qwen/model","max_tokens":64,"messages":[
                {"role":"user","content":"inspect"},
                {"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"inspect","input":{}}]},
                {"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":content}]}
            ]})
        } else {
            json!({"model":"work/qwen/model","input":[
                {"role":"user","content":"inspect"},
                {"type":"function_call","call_id":"t1","name":"inspect","arguments":"{}"},
                {"type":"function_call_output","call_id":"t1","output":content}
            ]})
        };
        provider.push(vec![
            ModelEvent::TextDelta("ok".into()),
            ModelEvent::Done(FinishReason::Stop),
        ]);
        let (status, response) = send(router.clone(), "POST", path, Some("secret"), body).await;
        assert_eq!(status, StatusCode::OK, "{response}");
        let requests = provider.requests();
        let ProjectedContent::ToolResult(result) = &requests.last().unwrap().history[2].content
        else {
            panic!("expected a tool result")
        };
        assert_eq!(
            (&*result.call_id, &*result.name, &*result.content),
            ("t1", "inspect", fallback)
        );
        assert_eq!(result.provider_parts, parts);
    }
}
