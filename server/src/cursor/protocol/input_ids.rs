//! Keep the user's message identity and the injection receipt distinct across checkpoints.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};

const INJECTED_USER: &str = "runtime:injected-user:";

// Either opaque id can contain colons. Only the first needs encoding.
pub(crate) fn injected_user(message_id: &str, injection_id: &str) -> String {
    format!(
        "{INJECTED_USER}{}:{injection_id}",
        URL_SAFE_NO_PAD.encode(message_id)
    )
}

pub(crate) fn runtime_event_id(wire_id: &str) -> Option<String> {
    if let Some(pair) = wire_id.strip_prefix(INJECTED_USER) {
        let (_, injection) = pair.split_once(':')?;
        return Some(format!("inject-context:{injection}"));
    }
    wire_id.strip_prefix("runtime:").map(str::to_owned)
}

pub(crate) fn injected_user_id(wire_id: &str) -> Option<String> {
    let (encoded, _) = wire_id.strip_prefix(INJECTED_USER)?.split_once(':')?;
    String::from_utf8(URL_SAFE_NO_PAD.decode(encoded).ok()?).ok()
}
