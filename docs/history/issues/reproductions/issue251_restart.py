"""Resume a child on another connection after losing all in-memory role information."""
from contextlib import closing
import json
import re
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue251_readonly import CONTEXT, ROLES, respond
from issue296_recovery import Model
from pr493_run import direct_frames


class Provider(Model):
    def log_message(self, *_):
        pass


def updated_context(case):
    if case in ("omit", "local", "resume", "import"):
        return ""
    if case in ("partial", "partialLocal", "partialResume"):
        return ('request_context {custom_subagents_info_complete:false '
                'hooks_additional_context:"NEXT_CONTEXT"}')
    if case == "clear":
        return 'request_context {custom_subagents_info_complete:true}'
    if case in ("changed", "partialDefault"):
        value = CONTEXT.replace("MODE_READONLY", "MODE_DEFAULT")
        if case == "partialDefault":
            return value[:-1] + " custom_subagents_info_complete:false}"
        return value
    assert case == "same"
    return CONTEXT


def exercise(port, codec, mock, db, env):
    _, case, role_key = mock.mode.split("-")
    role, readonly = ROLES[role_key]
    path = str(db.parent / "role.rs")
    mock.tools = [None, ("change", "StrReplace", dict(path=path, old_string="before",
                                                       new_string="after")), None]
    root = ('run_request {conversation_id:"child" subagent_type_name:' + json.dumps(role) +
            ' requested_model {model_id:"test-model"} ')
    state = ""
    retry = case.startswith("retry")
    if retry:
        case = case[len("retry"):]
    for index in range(2):
        context = updated_context(case) if index else CONTEXT
        if index and case in ("local", "partialLocal"):
            state = ""
        if index and case == "import":
            # Force import via message roots instead of matching the full presentation.
            state = re.sub(r"(?m)^  turns: .*\n", "", state)
            assert "turns:" not in state and "root_prompt_messages_json:" in state
        if index and case in ("resume", "partialResume"):
            request = root + state + "action {resume_action {" + context + "}}}"
        else:
            request = (root + state + 'action {user_message_action {user_message {text:"Go" '
                       'message_id:"m' + str(0 if retry else index) + '" mode:AGENT_MODE_AGENT} ' + context + "}}}")
        stream = (frames(port, "second", codec, request) if index else
                  direct_frames(port, "first", codec, request, True))
        ops, mode = [], None
        for frame, append in stream:
            if "conversation_checkpoint_update {" in frame:
                state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
                mode = re.search(r"^  mode: AGENT_MODE_(\w+)", state, re.M)[1]
            if "exec_server_message {" not in frame:
                continue
            assert index and path in frame
            if "read_args {" in frame:
                ops.append("read")
                result = 'read_result {success {content:"before"'
            else:
                assert "write_args {" in frame
                ops.append("write")
                result = 'write_result {success {file_content_after_write:"after"'
            respond(frame, append, result + " path:" + json.dumps(path) + "}}")
        denied = readonly and not (index and case in ("changed", "clear"))
        assert mode == ("ASK" if denied else "AGENT"), (mock.mode, index, mode, ops)
        assert ops == ([] if denied or not index else ["read", "write"]), ops
        key = "messages" if mock.endpoint == CHAT else "input"
        history = mock.calls[-1][key]
        body = json.dumps(history)
        assert "subagent_roles" not in body
        assert ("Apply changes" in body) == (role_key == "writer")
        assert ("Inspect only" in body) == (role_key == "reader")
        if role_key == "reader":
            active = body.rfind("Inspect only") > body.rfind("No custom subagent role is active")
            assert active == (not index or case != "clear")
        if not index:
            assert len(mock.calls) == 1
            mock.restart()
        else:
            prefix = mock.calls[0][key]
            if not retry or case != "partial":
                assert history[:len(prefix)] == prefix
            if retry:
                assert state.count("turns:") == 1
            assert body.count("NEXT_CONTEXT") == int("NEXT_CONTEXT" in context)
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        assert conn.execute("SELECT call_id,status,result_is_error FROM tool_round_calls").fetchall() == [
            ("change", "completed", int(denied))]
        rows = conn.execute("SELECT payload_json FROM messages WHERE message_id LIKE 'request-context:%'").fetchall()
        assert rows
        for row, in rows:
            assert ("Apply changes" not in row or role_key == "writer")
            assert ("Inspect only" not in row or role_key == "reader")
    assert len(mock.calls) == 3
    print(mock.mode, mode, ops, flush=True)


if __name__ == "__main__":
    cases = ["omit", "local", "partial", "partialLocal", "changed", "resume", "same",
             "partialResume", "partialDefault", "import", "clear", "retryomit", "retrylocal", "retrypartial"]
    modes = [case + "-reader" for case in cases] + [
        "partial-" + role for role in ("writer", "guide", "normal")]
    run_cases({CHAT: ["chat-" + name for name in modes],
               RESPONSES: ["responses-" + name for name in modes]}, Provider, exercise)
