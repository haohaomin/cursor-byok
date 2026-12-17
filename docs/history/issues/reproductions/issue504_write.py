"""Separate incomplete Responses headers and failed envelopes from a valid Write retry."""
from contextlib import closing
import json
import re
import sqlite3

from cursor_loopback import RESPONSES, ToolModel, frames, run_cases
from issue296_endings import raw

TARGET = "/client/fixture.txt"
MODES = ["header", "missing", "failed", "incomplete", "nested-error"]


class Model(ToolModel):
    tools = [None, ("valid", "Write", {"path": TARGET, "contents": "CORRECT"}), None]

    def reply_frames(self, reply):
        if len(self.server.calls) != 1:
            yield reply
            return
        case = self.server.mode
        header = case in ("header", "missing")
        item = {"type": "function_call", "id": "fc_first", "call_id": "first", "name": "Write",
                "status": "in_progress", "arguments": "" if header else
                json.dumps({"path": TARGET, "contents": "WRONG"})}
        yield {"type": "response.output_item.added", "output_index": 0, "item": item}
        final = {"id": "resp_bad", "status": "completed"}
        if case == "missing":
            final["output"] = [{**item, "status": "completed"}]
            del final["output"][0]["arguments"]
        elif not header:
            final["output"] = [{**item, "status": "completed"}]
            if case == "nested-error":
                final["error"] = {"type": "server_error", "code": "server_error", "message": "interrupted"}
            else:
                final["status"] = case
        yield {"type": "response.completed", "response": final}

    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    request = ('run_request {conversation_id:"test" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Write a fixture" '
               'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    actions, ended = [], 0
    for frame, append in frames(port, mock.mode, codec, request):
        ended += "turn_ended {" in frame
        if "exec_server_message {" in frame:
            uid = re.search(r"\bid: (\d+)", frame)
            call = raw(frame, "exec_id").decode()
            if "read_args {" in frame:
                actions.append((call, "read"))
                reply = 'read_result {success {content:"BEFORE"'
            else:
                assert "write_args {" in frame
                text = raw(frame, "file_text").decode()
                actions.append((call, text))
                reply = 'write_result {success {file_content_after_write:' + json.dumps(text)
            append("exec_client_message {id:" + (uid[1] if uid else "0") + " exec_id:" + json.dumps(call) +
                   " " + reply + " path:" + json.dumps(TARGET) + "}}}")
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        rows = conn.execute("SELECT call_id,result_is_error FROM tool_round_calls ORDER BY rowid").fetchall()
    same = len(mock.calls) >= 2 and mock.calls[0]["input"] == mock.calls[1]["input"]
    print(mock.mode, actions, rows, "same input", same, flush=True)
    assert same and len(mock.calls) == 3 and ended == 1
    assert rows == [("valid", 0)] and actions == [("valid", "read"), ("valid", "CORRECT")]


if __name__ == "__main__":
    run_cases({RESPONSES: MODES}, Model, exercise)
