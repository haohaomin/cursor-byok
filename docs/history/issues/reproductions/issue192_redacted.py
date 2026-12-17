"""Only ordinary full reads can supply the baseline for a subsequent edit."""
from contextlib import closing
import json
import re
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue296_endings import raw
from issue296_recovery import Model


def exercise(port, codec, mock, db, env):
    path = "/client/sample.txt"
    source = "old\n[REDACTED]\n"
    edit = dict(path=path, old_string="old", new_string="new")
    mock.tools = [("masked", "StrReplace", edit), ("whole", "Write", dict(path=path, contents="new")),
                  ("visible", "Read", dict(path=path)), ("literal", "StrReplace", edit)]
    request = ('run_request {conversation_id:"history" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Edit fixture" '
               'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    reads, writes, errors, checkpoint = [], [], [], ""
    for frame, append in frames(port, mock.mode, codec, request):
        if "exec_server_message {" in frame:
            uid = re.search(r"\bid: (\d+)", frame)
            call = raw(frame, "exec_id").decode()
            if "read_args {" in frame:
                reads.append(call)
                result = "read_result" if call == "literal" else "redacted_read_result"
                reply = result + " {success {content:" + json.dumps(source)
            else:
                assert "write_args {" in frame
                writes.append(call)
                assert call == "literal", ("unexpected write from masked baseline", call, raw(frame, "file_text"))
                assert raw(frame, "file_text") == b"new\n[REDACTED]\n"
                reply = "write_result {success {file_content_after_write:" + json.dumps("new\n[REDACTED]\n")
            append("exec_client_message {id:" + (uid[1] if uid else "0") + " exec_id:" + json.dumps(call) +
                   " " + reply + " path:" + json.dumps(path) + "}}}")
        if "tool_call_completed {" in frame and "edit_tool_call {" in frame and "error {" in frame:
            assert "redacted" in frame and "[REDACTED]" not in frame
            errors.append(frame)
        if "conversation_checkpoint_update {" in frame:
            checkpoint = frame
            if not writes:
                assert "file_states_v2 {" not in checkpoint
    assert reads == ["masked", "whole", "visible", "literal"] and writes == ["literal"]
    assert len(errors) == 2 and checkpoint.count("file_states_v2 {") == 1
    assert len(mock.calls) == 5
    key = "messages" if mock.endpoint == CHAT else "input"
    for i in range(1, len(mock.calls)):
        first, next_input = mock.calls[i - 1][key], mock.calls[i][key]
        assert next_input[:len(first)] == first
        last = json.dumps(next_input[len(first):])
        if i <= 2:
            assert "redacted" in last and "[REDACTED]" not in last
        elif i == 3:
            assert "[REDACTED]" in last
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        rows = conn.execute("SELECT call_id, result_is_error FROM tool_round_calls").fetchall()
        assert dict(rows) == {"masked": 1, "whole": 1, "visible": 0, "literal": 0}
    print(mock.mode, "two blocked edits, one visible read, one literal edit", flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Model, exercise)
