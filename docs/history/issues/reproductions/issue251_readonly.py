"""Verify Task read-only dispatch and direct child file edits with two local connections."""
from contextlib import closing
import json
import re
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue296_recovery import Model


ROLES = {"reader": ("Inspector", True), "writer": ("inspector", False),
         "guide": ("cursor-guide", True), "normal": ("generalPurpose", False)}
CONTEXT = ('request_context {custom_subagents {name:"Inspector" prompt:"Inspect only" '
           'permission_mode:CUSTOM_SUBAGENT_PERMISSION_MODE_READONLY} '
           'custom_subagents {name:"inspector" prompt:"Apply changes" '
           'permission_mode:CUSTOM_SUBAGENT_PERMISSION_MODE_DEFAULT}}')


def respond(frame, append, result):
    number = re.search(r"\bid: (\d+)", frame)
    exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
    append("exec_client_message {id:" + (number[1] if number else "0") +
           " exec_id:" + exec_id + " " + result + "}")


def exercise(port, codec, mock, db, env):
    role, readonly = ROLES[mock.mode.split("-")[-1]]
    path = str(db.parent / "main.rs")
    mock.tools = [("task", "Task", dict(description="Review", prompt="Inspect", subagent_type=role)),
                  ("change", "StrReplace", dict(path=path, old_string="before", new_string="after")),
                  None, None]
    parent = ('run_request {conversation_id:"root" requested_model {model_id:"test-model"} '
              'action {user_message_action {user_message {text:"Review" message_id:"initial" '
              'mode:AGENT_MODE_AGENT} ' + CONTEXT + '}}}')
    child = ('run_request {conversation_id:"child" subagent_type_name:' + json.dumps(role) +
             ' requested_model {model_id:"test-model"} action {user_message_action {'
             'user_message {text:"Inspect" mode:AGENT_MODE_AGENT} ' + CONTEXT + '}}}')
    headers = {"x-parent-request-id": "parent", "x-parent-agent-tool-call-id": "task"}
    seen, operations, saved_mode = [], [], None
    for frame, append in frames(port, "parent", codec, parent):
        if "exec_server_message {" not in frame:
            continue
        assert "subagent_args {" in frame and 'subagent_type: "' + role + '"' in frame
        seen.append("readonly: true" in frame)
        # Deliberately submit Agent again. The child must apply its own role configuration.
        for message, reply in frames(port, "child", codec, child, parent_headers=headers):
            if "conversation_checkpoint_update {" in message:
                saved_mode = re.search(r"^  mode: AGENT_MODE_(\w+)", message, re.M)[1]
            if "exec_server_message {" in message:
                assert path in message
                if "read_args {" in message:
                    operations.append("read")
                    result = 'read_result {success {content:"before"'
                else:
                    assert "write_args {" in message
                    operations.append("write")
                    result = 'write_result {success {file_content_after_write:"after"'
                respond(message, reply, result + " path:" + json.dumps(path) + "}}")
        respond(frame, append, 'subagent_result {success {agent_id:"child" final_message:"Done"}}')
    print(mock.mode, role, seen, saved_mode, operations, flush=True)
    assert seen == [readonly]
    assert saved_mode == ("ASK" if readonly else "AGENT")
    assert operations == ([] if readonly else ["read", "write"])
    assert len(mock.calls) == 4
    key = "messages" if mock.endpoint == CHAT else "input"
    first, child1, child2, last = [r[key] for r in mock.calls]
    assert last[:len(first)] == first and child2[:len(child1)] == child1
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        assert dict(conn.execute("SELECT call_id,result_is_error FROM tool_round_calls")) == {
            "task": 0, "change": int(readonly)}
        assert dict(conn.execute("SELECT conversation_id,status FROM runs")) == {
            "child": "completed", "root": "completed"}


if __name__ == "__main__":
    run_cases({CHAT: ["chat-" + name for name in ROLES],
               RESPONSES: ["responses-" + name for name in ROLES]}, Model, exercise)
