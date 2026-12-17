"""Copy the exact path advertised by Shell to Read. Compare it to the native Await path."""
import json
import re
import secrets
import sys

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases, tool_history
from issue244_notifications import values

CASES = ("foreground", "failure", "background", "no-folder")
SHELL_ID = "610184"


class Model(ToolModel):
    @property
    def tools(self):
        result = [("shell", "Shell", {"command": "printf sample", "block_until_ms": 1000})]
        if len(self.server.calls) < 2:
            return result
        second = self.server.calls[1]
        if self.server.endpoint == CHAT:
            body, = [m["content"] for m in second["messages"] if m.get("role") == "tool"]
        else:
            body, = [m["output"] for m in second["input"] if m.get("type") == "function_call_output"]
        paths = re.findall("^output_file_path=(.+)$", body, re.M)
        self.server.paths = paths
        if paths:
            result.append(("read", "Read", {"path": paths[0]}))
            if self.server.mode.endswith("background"):
                result.append(("await", "Await", {"task_id": SHELL_ID, "block_until_ms": 0}))
        return result


def exercise(port, codec, mock, db, env):
    case = mock.mode.split("-", 1)[1]
    bg = case in ("background", "no-folder")
    folder = db.parent / "项目 测试" / "terminals"
    folder.mkdir(parents=True)
    path = folder / (SHELL_ID + ".txt") if bg else db.parent / "输出 文件.log"
    marker = secrets.token_hex(10)
    contents = "---\nstatus: succeeded\n---\n" + marker + "\n---\nexit_code: 0\n---\n"
    if not bg:
        contents = "head-" + "a" * 22000 + marker + "b" * 22000 + "-tail"
    path.write_text(contents)
    context = "" if case == "no-folder" else "request_context {env {terminals_folder:" + json.dumps(str(folder) + "/", ensure_ascii=False) + "}}"
    request = ('run_request {conversation_id:"output" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Show the output file" message_id:"start" '
               'mode:AGENT_MODE_AGENT} ' + context + '}}}')
    reads, cards = [], 0
    for frame, append in frames(port, mock.mode, codec, request):
        if "exec_server_message {" in frame:
            uid = re.search(r"\bid: (\d+)", frame)[1]
            eid = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            prefix = "exec_client_message {id:" + uid + " exec_id:" + eid
            if "shell_stream_args {" in frame:
                if bg:
                    finish = 'backgrounded {shell_id:' + SHELL_ID + ' command:"printf sample"}'
                else:
                    append(prefix + ' shell_stream {stdout {data:' + json.dumps(contents) + '}}}')
                    finish = ('exit {code:' + ("23" if case == "failure" else "0") +
                              ' output_location {file_path:' + json.dumps(str(path), ensure_ascii=False) +
                              ' size_bytes:' + str(path.stat().st_size) + ' line_count:1}}')
                append(prefix + ' shell_stream {' + finish + '}}',
                       'exec_client_control_message {stream_close {id:' + uid + '}}')
            else:
                assert "read_args {" in frame
                actual = values(frame, "path")[0].decode()
                assert actual == str(path), actual
                reads.append(actual)
                append(prefix + ' read_result {success {path:' + json.dumps(actual, ensure_ascii=False) +
                       ' file_size:' + str(path.stat().st_size) + ' content:' + json.dumps(path.read_text()) + '}}}')
        cards += int("tool_call_completed {" in frame)
    expected = [] if case == "no-folder" else [str(path)]
    seen, saved = tool_history(mock, db)
    print(mock.mode, "reported paths", len(mock.paths), "client reads", len(reads), "cards", cards, flush=True)
    assert mock.paths == expected, (mock.paths, seen[0][1][:145])
    assert reads == expected * (2 if bg else 1)
    assert cards == len(seen) == 1 + len(reads) == len(mock.calls) - 1
    assert marker not in seen[0][1] and bool(saved[0][2]) == (case == "failure")
    if reads:
        assert seen[1][0] == "read" and marker in seen[1][1]
    if case == "background":
        assert seen[2][0] == "await" and json.loads(seen[2][1])["output_file_path"] == reads[0]
    if case == "no-folder":
        assert "shell_id=" + SHELL_ID in seen[0][1]


if __name__ == "__main__":
    selected = sys.argv[1:] or CASES
    assert set(selected) <= set(CASES)
    run_cases({CHAT: ["chat-" + x for x in selected],
               RESPONSES: ["responses-" + x for x in selected]}, Model, exercise)
