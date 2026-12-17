"""Combine two 503 retries with truncated streams, restart, and resume from a stale checkpoint."""
from contextlib import closing
import json
import re
import secrets
import sqlite3
import sys

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases, tool_history
from issue244_notifications import values


class Provider(ToolModel):
    tools = [("fetch", "Read", {"path": "/client/key.txt"})] + [None] * 10

    def do_POST(self):
        number = len(self.server.calls) + 1
        if number in (1, 11):
            return super().do_POST()
        assert self.path == self.server.endpoint
        self.server.calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        if number in (2, 3):
            body = b'{"error":{"message":"temporarily unavailable"}}'
            self.send_response(503)
            self.send_header("Content-Type", "application/json")
        else:
            # No finish_reason / response.completed before the HTTP body ends.
            text = "partial-" + secrets.token_hex(9)
            self.server.markers.append(text)
            if self.path == CHAT:
                event = {"choices": [{"index": 0, "delta": {"content": text}}]}
            else:
                event = {"type": "response.output_text.delta", "output_index": 0, "delta": text}
            body = ("data: " + json.dumps(event) + "\n\n").encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def exercise(port, codec, mock, db, env):
    mock.markers = []
    token = "read-" + secrets.token_hex(9)
    base = 'run_request {conversation_id:"retry" requested_model {model_id:"test-model"} '
    request = base + ('action {user_message_action {user_message {text:"Read and continue" '
                      'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    state, received, errors, reads = "", [], [], 0
    for frame, append in frames(port, mock.mode, codec, request, "stream ended without",
                                observe_error=errors.append):
        if "exec_server_message {" in frame:
            assert "read_args {" in frame and "/client/key.txt" in frame
            uid = re.search(r"\bid: (\d+)", frame)[1]
            eid = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            reads += 1
            append("exec_client_message {id:" + uid + " exec_id:" + eid +
                   ' read_result {success {path:"/client/key.txt" content:"' + token + '"}}}')
        if "text_delta {" in frame:
            received.extend(text.decode() for text in values(frame, "text"))
        if "conversation_checkpoint_update {" in frame and not received and "pending_tool_calls:" not in frame:
            state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
    assert len(errors) == reads == 1 and len(mock.calls) == 10
    assert len(mock.markers) == 7 and "".join(received) == "".join(mock.markers)
    assert len(values(state, "turns")) == 1
    assert mock.calls[1] == mock.calls[2] == mock.calls[3], "503 changed the request"
    mock.restart()
    if mock.mode.endswith("omitted"):
        state = ""
    resume = base + state + ' action {resume_action {}}}'
    answer = []
    for frame, _ in frames(port, "resume", codec, resume):
        assert "exec_server_message {" not in frame
        if "text_delta {" in frame:
            answer.extend(text.decode() for text in values(frame, "text"))
    assert "".join(answer) == "Done" and len(mock.calls) == 11
    seen, _ = tool_history(mock, db, ("failed", "completed"))
    assert len(seen) == 1 and token in seen[0][1]
    key = "messages" if mock.endpoint == CHAT else "input"
    for number, call in enumerate(mock.calls, 1):
        text = json.dumps(call[key])
        assert text.count("You are now in Agent mode.") == 1, number
        assert text.count("You are still in **Agent Mode**") == 1, number
        assert text.count(token) == int(number > 1)
        assert re.findall("partial-[a-f0-9]{18}", text) == mock.markers[:max(0, number - 4)], number
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        assert conn.execute("SELECT COUNT(*) FROM tool_round_calls").fetchone() == (1,)
    print(mock.mode, "11 calls, 2 unchanged retries, 7 partials, one Read, stable reminders", flush=True)


if __name__ == "__main__":
    names = sys.argv[1:] or ["chat-stale", "responses-stale", "chat-omitted", "responses-omitted"]
    for name in names:
        assert name in ("chat-stale", "responses-stale", "chat-omitted", "responses-omitted")
        run_cases({CHAT if name.startswith("chat") else RESPONSES: [name]}, Provider, exercise)
