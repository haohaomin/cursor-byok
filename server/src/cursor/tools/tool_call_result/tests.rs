use super::*;

#[test]
fn image_blob_persistence_preserves_hook_context() {
    let call = ToolCall {
        index: 0,
        call_id: "read-image".into(),
        model_call_id: "model".into(),
        name: "Read".into(),
        arguments: serde_json::json!({"path":"/client/image.png"}),
        arguments_text: "{}".into(),
        argument_error: None,
    };
    let image = ReadImage {
        data: vec![1, 2, 3],
        mime_type: "image/png".into(),
        path: "/client/image.png".into(),
    };
    let mut completion = ToolCompletion::new(
        &call,
        0,
        ToolResult {
            call_id: call.call_id.clone(),
            content: "Read image file: /client/image.png".into(),
            is_error: false,
            image: None,
        },
        pb::tool_call::Tool::ReadToolCall(pb::ReadToolCall {
            result: Some(pb::ReadToolResult {
                result: Some(pb::read_tool_result::Result::Success(pb::ReadToolSuccess {
                    output: Some(pb::read_tool_success::Output::Data(image.data.clone())),
                    ..Default::default()
                })),
            }),
            ..Default::default()
        }),
    )
    .with_hook_additional_contexts(vec![pb::HookAdditionalContext {
        hook_event_name: "afterReadFile".into(),
        content: "IMAGE_HOOK".into(),
    }]);
    let before = completion.result().content.clone();
    let blob_id = BlobId::from_bytes(&[42; 32]).unwrap();
    completion.persist_read_image(&blob_id, &image).unwrap();
    assert_eq!(completion.result().content, before);
    assert!(completion.result().content.contains("IMAGE_HOOK"));
    assert_eq!(
        completion.result().image.as_ref().unwrap().blob_id,
        blob_id.to_base64()
    );
    let Some(pb::tool_call::Tool::ReadToolCall(tool)) = &completion.tool_call().tool else {
        panic!("Read card")
    };
    let Some(pb::read_tool_result::Result::Success(success)) =
        &tool.result.as_ref().unwrap().result
    else {
        panic!("success")
    };
    assert!(
        matches!(&success.output, Some(pb::read_tool_success::Output::DataBlobId(id)) if id == blob_id.as_bytes())
    );
}
