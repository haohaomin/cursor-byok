"""Check real Connect edit cards and checkpoint snapshots against isolated Cursor Review."""
import ast
from contextlib import closing
from hashlib import sha256
from http.server import BaseHTTPRequestHandler
import json
from pathlib import Path
import re
import sqlite3
import subprocess

from cursor_loopback import frames, run_cases


class Mock(BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path == self.server.endpoint
        self.server.calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        done = len(self.server.calls) == 2
        fn = {"name": self.server.tool, "arguments": json.dumps(self.server.args)}
        delta = {"content": "Done"} if done else {"tool_calls": [
            {"index": 0, "id": "edit", "type": "function", "function": fn}]}
        reply = {"choices": [{"index": 0, "delta": delta,
                              "finish_reason": "stop" if done else "tool_calls"}]}
        body = ("data: " + json.dumps(reply) + "\n\n").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def raw(frame, field):
    match = re.search(r'^\s*' + field + r': (".*")$', frame, re.M)
    assert match, (field, frame[:160])
    return ast.literal_eval("b" + match[1])


def exercise(port, codec, mock, db, env):
    file = db.parent / "history.txt"
    mock.args = {"path": str(file)}
    if mock.mode == "replace":
        before = "unchanged line with text\r\n" * 1600 + "old value\r\n"
        requested = before.replace("\r\n", "\n").replace("old value", "new value")
        after = requested
        mock.tool = "StrReplace"
        mock.args.update(old_string="old value", new_string="new value")
    else:
        before = requested = "first\n第二行\nthird\n"
        after = "first\r\n第二行\rthird\r\n"
        mock.tool = "Write"
        mock.args.update(contents=requested)
    file.write_bytes(before.encode())
    request = ('run_request {conversation_id:"history" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Edit test file" '
               'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    cards, actions, checkpoint = [], [], ""
    for frame, append in frames(port, mock.mode, codec, request):
        if "exec_server_message {" in frame:
            assert raw(frame, "path").decode() == str(file)
            uid = re.search(r"\bid: (\d+)", frame)
            exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            if "read_args {" in frame:
                actions.append("read")
                result = "read_result {success {content:" + json.dumps(file.read_bytes().decode())
            else:
                assert "write_args {" in frame and "return_file_content_after_write: true" in frame
                text = raw(frame, "file_text")
                assert text == requested.encode()
                actions.append("write")
                file.write_bytes(text if mock.mode == "replace" else after.encode())
                result = ("write_result {success {file_content_after_write:" +
                          json.dumps(file.read_bytes().decode()))
            append("exec_client_message {id:" + (uid[1] if uid else "0") +
                   " exec_id:" + exec_id + " " + result + " path:" + json.dumps(str(file)) + "}}}")
        if "edit_tool_call {" in frame and "tool_call_completed {" in frame:
            cards.append(frame)
        if "conversation_checkpoint_update {" in frame:
            checkpoint = frame
    assert actions == ["read", "write"] and len(cards) == 1 and len(mock.calls) == 2, actions
    count = int(mock.mode == "replace")
    assert all(f"lines_{direction}: {count}" in cards[0] for direction in ("added", "removed"))
    diff = raw(cards[0], "diff_string")
    assert b"[truncated:" not in diff
    if count:
        assert b"-old value\n+new value\n" in diff
    else:
        assert diff == b""
    assert checkpoint.count("file_states_v2 {") == 1
    state = checkpoint.split("file_states_v2 {")[1].split("\n  }")[0]
    assert raw(state, "key").decode() == str(file)
    snapshots = {}
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        assert conn.execute("SELECT status FROM runs").fetchall() == [("completed",)]
        for field, key, text in [("initial_content", "before", before), ("content", "after", after)]:
            digest = raw(state, field)
            assert digest == sha256(text.encode()).digest()
            data, = conn.execute("SELECT data FROM blobs WHERE blob_id = ?", (digest,)).fetchone()
            assert data == text.encode()
            snapshots[key] = data.decode()
    print(mock.mode, "added/removed", count, "diff bytes", len(diff), "snapshots matched", flush=True)
    script = Path(__file__).with_suffix(".mjs")
    sample = dict(name=mock.mode, disk=file.read_bytes().decode(), **snapshots)
    if count:
        sample["expected"] = "modified"
    subprocess.run(["node", script, "--stdin"], input=json.dumps(sample).encode(), check=True)


if __name__ == "__main__":
    run_cases({"/v1/chat/completions": ["replace", "format"]}, Mock, exercise)
