"""Exercise short and complete edit baselines with a synthetic local client."""
import json
import re

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases, tool_history
from issue296_endings import raw


class Scenario(ToolModel):
    def log_message(self, *_):
        pass

    @property
    def tools(self):
        return self.server.tools


def exercise(port, codec, mock, db, env):
    path = str(db.parent / "fixture.txt")
    edit = dict(path=path, old_string="old", new_string="new")
    book = dict(target_notebook=path, cell_idx=0, old_string="old", new_string="new")
    notebook = '{"cells":[{"cell_type":"code","source":["old"]}]}'
    cases = [
        ("short-edit", "StrReplace", edit, "old", 4),
        ("empty-write", "Write", dict(path=path, contents="new"), "", 4),
        ("short-book", "EditNotebook", book, notebook, 4),
        ("short-read", "Read", dict(path=path), "old", 4),
        ("full-edit", "StrReplace", edit, "head\nold\ntail\n", 4),
        ("crlf", "StrReplace", edit, "head\r\nold\r\ntail\r\n", 4),
        ("cr", "StrReplace", edit, "head\rold\rtail\r", 4),
        ("unknown", "StrReplace", edit, "head\nold\ntail\n", 0),
    ]
    mock.tools = [(uid, tool, args) for uid, tool, args, _, _ in cases]
    edits = []
    reads = []
    request = ('run_request {conversation_id:"read" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Inspect" message_id:"start" '
               'mode:AGENT_MODE_AGENT}}}}')
    for frame, append in frames(port, mock.mode, codec, request):
        if "exec_server_message {" not in frame:
            continue
        uid = raw(frame, "exec_id").decode()
        number = re.search(r"\bid: (\d+)", frame)
        response = "exec_client_message {id:" + (number[1] if number else "0") + " exec_id:" + json.dumps(uid)
        if "read_args {" in frame:
            case, _, _, data, lines = next(item for item in cases if item[0] == uid)
            reads.append(case)
            response += " read_result {success {path:" + json.dumps(path) + " content:" + json.dumps(data)
            response += " total_lines:" + str(lines) + "}}}"
        else:
            assert "write_args {" in frame
            text = raw(frame, "file_text").decode()
            edits.append((uid, text))
            response += " write_result {success {path:" + json.dumps(path) + " file_content_after_write:"
            response += json.dumps(text) + "}}}"
        append(response)
    _, saved = tool_history(mock, db)
    print(mock.mode, "reads", reads, "writes", edits, "errors", [r[2] for r in saved], flush=True)
    assert reads == [case[0] for case in cases]
    assert edits == [(uid, "head\nnew\ntail\n") for uid in ("full-edit", "crlf", "cr", "unknown")]
    assert [r[2] for r in saved] == [1]*4 + [0]*4
    assert len(mock.calls) == len(cases) + 1


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Scenario, exercise)
