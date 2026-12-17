"""A prewarmed Run must survive a failed multi-batch compaction and a restart."""
from contextlib import closing
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler
import json
import sqlite3
import subprocess

from cursor_loopback import CHAT, RESPONSES, LOCAL, field, frames, run_cases

SOURCE = "ORIGINAL_ANSWER_" * 10000


class Model(BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path == self.server.endpoint
        calls = self.server.calls
        calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        step = len(calls)
        if step in (2, 3, 6, 9, 12):
            events = [{"type": "error", "code": "context_length_exceeded", "message": "input refused"}]
        else:
            truncated = step in (4, 7, 10)
            text = {1: SOURCE, 13: "RESTORED"}.get(step, "PARTIAL" if truncated else "INTERMEDIATE")
            if self.path == CHAT:
                events = [{"choices": [{"delta": {"content": text},
                                        "finish_reason": "length" if truncated else "stop"}]}]
            else:
                status = "incomplete" if truncated else "completed"
                events = [{"type": "response.output_text.delta", "output_index": 0, "delta": text},
                          {"type": "response." + status, "response": {"status": status}}]
        body = "".join("data: " + json.dumps(event) + "\n\n" for event in events).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


def prewarm(port, codec, phase):
    message = ('prewarm_request {conversation_id:"test" model_details {model_id:"test-model"} '
               'custom_system_prompt:"PREWARM_ONLY"}')
    data = subprocess.check_output([*codec, "--encode=agent.v1.AgentClientMessage"], input=message.encode())
    wire = field(2, field(1, phase.encode())) + field(4, data)
    with closing(HTTPConnection(LOCAL, port, timeout=5)) as client:
        client.request("POST", "/aiserver.v1.BidiService/BidiAppend", wire,
                       {"Content-Type": "application/proto", "x-server-upstream-url": "http://127.0.0.1:1"})
        response = client.getresponse()
        assert response.status == 200, (response.status, response.read())
        response.read()


def exercise(port, codec, mock, db, env):
    with closing(sqlite3.connect(db.as_uri() + "?mode=rw", uri=True)) as conn, conn:
        conn.execute("UPDATE model_configs SET context_window_tokens=200000")
    state = ""
    started = completed = 0
    for phase, count in [("EARLY_GOAL", 1), ("CURRENT_REQUEST", 12), ("resume", 13)]:
        if phase == "resume":
            mock.restart()
            action = "resume_action {}"
        else:
            action = ('user_message_action {user_message {text:"' + phase + '" message_id:"' +
                      phase + '" mode:AGENT_MODE_AGENT}}')
        request = ('run_request {conversation_id:"test" requested_model {model_id:"test-model"} ' +
                   state + ' action {' + action + '}}')
        before = len(mock.calls)
        prewarm(port, codec, phase)
        assert len(mock.calls) == before
        expected = "input refused" if phase == "CURRENT_REQUEST" else None
        for frame, _ in frames(port, phase, codec, request, expected, initial_seq=1):
            if "conversation_checkpoint_update {" in frame:
                state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
            started += int("summary_started {" in frame)
            completed += int("summary_completed {" in frame)
        print(mock.mode, phase, len(mock.calls), "calls", started, "started", completed, "committed", flush=True)
        assert len(mock.calls) == count and state and "self_summary_count:" not in state
    assert (started, completed) == (1, 0)
    key = "messages" if mock.endpoint == CHAT else "input"
    # Resume adds its own instruction after the intact failed request.
    before, resumed = mock.calls[1][key], mock.calls[-1][key]
    assert before == resumed[:-1] and resumed[-1]["role"] == "user"
    assert json.dumps(resumed[-1]).count("<resume>") == 1
    last = json.dumps(mock.calls[-1][key])
    for marker in ["EARLY_GOAL", SOURCE, "CURRENT_REQUEST"]:
        assert last.count(marker) == 1
    assert not any(marker in last for marker in ("PARTIAL", "INTERMEDIATE"))
    assert "PREWARM_ONLY" not in json.dumps(mock.calls)
    assert all(not call.get("tools") for call in mock.calls[2:12])
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        assert conn.execute("SELECT status FROM runs ORDER BY rowid").fetchall() == [
            ("completed",), ("failed",), ("completed",)]


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Model, exercise)
