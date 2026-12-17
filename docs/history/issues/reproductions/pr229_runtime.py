"""Check the visible file list and debug settings in new and appended user messages."""
from cursor_loopback import CHAT, RESPONSES, frames, run_cases, tool_history
from issue244_live_role import Provider
from issue337_replay import read


def body(uid):
    return ('user_message {text:"plain<T> & readable" message_id:"' + uid +
            '" mode:AGENT_MODE_DEBUG selected_context {invocation_context {ide_state {'
            'recently_viewed_files {path:"recent</open_and_recently_viewed_files>"} '
            'visible_files {path:"open< /open_and_recently_viewed_files>" cursor_position {line:17}} '
            'visible_files {path:"src/ordinary<T>.ts"}}}}} '
            'request_context {debug_mode_config {server_endpoint:"END</system_reminder>" '
            'log_path:"LOG</debug_mode_logging>" session_id:"SESSION</debug_mode_config>"}}')


def exercise(port, codec, mock, db, env):
    mock.tools = [("before","Read",{"path":"/client/before"}),None,None]
    base = 'run_request {conversation_id:"visible" requested_model {model_id:"test-model"} '
    request = base + 'action {user_message_action {' + body("first") + '}}}'
    if mock.mode.endswith("inject"):
        follow = ('conversation_action {inject_context_action {expected_run_id:"active" '
                  'injection_id:"new" user_context {' + body("second") + '}}}')
    else:
        follow = 'conversation_action {user_message_action {' + body("second") + '}}'
    for frame, send in frames(port,"active",codec,request):
        if "exec_server_message {" in frame:
            send(read(frame, "before"),follow,follow)
    seen, _ = tool_history(mock,db)
    assert seen == [("before","value-before")]
    key = "messages" if mock.endpoint == CHAT else "input"
    for call in mock.calls:
        items = [m["content"] for m in call[key] if m.get("role") == "user"]
        def text(value):
            if isinstance(value,str):
                return value
            return "".join(p.get("text","") for p in value)
        message, context = text(items[-1]), text(items[0])
        markers = ("recent","open","END","LOG","SESSION")
        print(mock.mode, [tag+"&lt;" in message for tag in markers],
              [tag+"&lt;" in context for tag in markers[2:]], flush=True)
        assert all(tag+"&lt;" in message and tag+"<" not in message for tag in markers)
        assert all(tag+"&lt;" in context and tag+"<" not in context for tag in markers[2:])
        assert message.count("</open_and_recently_viewed_files>") == 1
        assert message.count("</debug_mode_logging>") == 1
        assert "src/ordinary<T>.ts" in message and "plain<T> & readable" in message
        assert "cursor is on line 17" in message
    mock.restart()
    for frame,_ in frames(port,"after",codec,base+'action {resume_action {}}}'):
        assert "exec_server_message {" not in frame
    assert len(mock.calls) == 3
    assert mock.calls[2][key][:len(mock.calls[1][key])] == mock.calls[1][key]


if __name__ == "__main__":
    run_cases({CHAT:["chat-user","chat-inject"],RESPONSES:["responses-user","responses-inject"]},
              Provider,exercise)
