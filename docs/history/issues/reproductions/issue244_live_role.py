"""Inspect runtime role, reminders and prepended notes on a live child."""
from cursor_loopback import CHAT, RESPONSES, frames, run_cases, tool_history
from issue244_notifications import values
from issue296_recovery import Model
from issue337_replay import read


class Provider(Model):
    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    child = "-child-" in mock.mode
    inject = mock.mode.endswith("inject")
    mock.tools = [("before", "Read", {"path":"/client/before"}), None, None]
    base = ('run_request {conversation_id:"live" requested_model {model_id:"test-model"} ' +
            ('subagent_type_name:"generalPurpose" ' if child else ""))
    request = base + ('action {user_message_action {prepend_user_messages {text:"FIRST_NOTE"} '
                      'user_message {text:"Start" message_id:"first" mode:AGENT_MODE_AGENT '
                      'subagent_system_reminder:"FIRST_REMINDER"}}}}')
    follow = ('user_message {text:"Correct" message_id:"second" mode:AGENT_MODE_AGENT '
              'subagent_system_reminder:"SECOND_REMINDER" '
              'hook_additional_contexts {hook_event_name:"beforeSubmitPrompt" content:"HOOK_BODY"}}')
    if inject:
        follow = ('conversation_action {inject_context_action {expected_run_id:"active" '
                  'injection_id:"claim" user_context {' + follow + '}}}')
    else:
        follow = ('conversation_action {user_message_action {prepend_user_messages {text:"OTHER_NOTE"} '
                  'prepend_user_messages {text:"LAST_NOTE"} ' + follow + '}}')
    delivered = []
    for frame, append in frames(port, "active", codec, request):
        if "exec_server_message {" in frame:
            append(read(frame,"before"), follow, follow)
        if "context_injection_state {" in frame and "delivered {" in frame:
            delivered.append(values(frame,"injection_id")[0].decode())
    seen, _ = tool_history(mock, db)
    assert seen == [("before","value-before")]
    key = "messages" if mock.endpoint == CHAT else "input"
    def user_messages(call):
        return [m["content"] for m in call[key] if m.get("role") == "user"]
    def text(content):
        if isinstance(content,str):
            return content
        return "".join(part.get("text","") for part in content)
    first, second = [text(user_messages(call)[-1]) for call in mock.calls]
    print(mock.mode, delivered, "child", ["inside a Task subagent" in m for m in (first,second)],
          "reminder",second.count("SECOND_REMINDER"),"hook",second.count("HOOK_BODY"),
          "joined", "OTHER_NOTE\n\nLAST_NOTE" in second, "literal",r"\n\n" in second, flush=True)
    assert delivered == (["claim"] if inject else ["user-message:second"])
    for body in (first, second):
        assert ("inside a Task subagent" in body) == child
        assert ("now in Agent mode" in body) != child
    assert first.count("FIRST_NOTE\n\nFIRST_REMINDER") == 1
    assert second.count("SECOND_REMINDER") == second.count("HOOK_BODY") == 1
    assert ("OTHER_NOTE\n\nLAST_NOTE\n\nSECOND_REMINDER" in second) != inject
    assert r"\n\n" not in second
    mock.restart()
    for frame,_ in frames(port,"check",codec,base+"action {resume_action {}}}"):
        assert "exec_server_message {" not in frame
    assert len(mock.calls) == 3
    assert mock.calls[-1][key][:len(mock.calls[1][key])] == mock.calls[1][key]


if __name__ == "__main__":
    modes = [role+"-"+action for role in ("child","root") for action in ("user","inject")]
    run_cases({CHAT:["chat-"+m for m in modes], RESPONSES:["responses-"+m for m in modes]}, Provider, exercise)
