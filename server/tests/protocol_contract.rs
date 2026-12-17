use cursor_server::cursor::protocol::proto::agent::v1 as pb;
use prost::Message;

#[test]
fn agent_store_conflict_args_preserve_quota_notice_preference() {
    let args = pb::AgentStoreConflictArgs {
        cursor: None,
        advance: Some(false),
        include_quota_notices: Some(true),
    };

    let encoded = args.encode_to_vec();
    let decoded = pb::AgentStoreConflictArgs::decode(encoded.as_slice()).unwrap();

    assert_eq!(decoded.advance, Some(false));
    assert_eq!(decoded.include_quota_notices, Some(true));
    assert_eq!(encoded.get(encoded.len() - 2..), Some(&[0x18, 0x01][..]));
}
