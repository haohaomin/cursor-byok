"""Interrupt a live summary with a follow-up, then reject the rebuilt history as too large."""
from contextlib import closing
from http.server import BaseHTTPRequestHandler
import json
import sqlite3
from threading import Event
from time import monotonic

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_notifications import decode, values
from issue337_replay import action, TEXT


class Mock(BaseHTTPRequestHandler):
    def do_POST(self):
        server = self.server
        assert self.path == server.endpoint
        server.calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        step = len(server.calls)
        if step == 3:
            # A user action must interrupt this request. Wait for its retry
            # before releasing the paused connection, never a fixed delay.
            server.started.set()
            assert server.retried.wait(12)
            return
        if step == 2:
            events = [{"type": "error", "code": "context_length_exceeded", "message": "input refused"}]
        else:
            if step == 4:
                server.retried.set()
            text = {1: "PREVIOUS_RESULT", 4: "UNFIT " * 24000, 5: "RESUMED"}[step]
            if self.path == CHAT:
                events = [{"choices": [{"delta": {"content": text}, "finish_reason": "stop"}]}]
            else:
                events = [{"type": "response.output_text.delta", "output_index": 0, "delta": text},
                          {"type": "response.completed", "response": {"status": "completed"}}]
        data = "".join("data: " + json.dumps(event) + "\n\n" for event in events).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    mock.started, mock.retried = Event(), Event()
    with closing(sqlite3.connect(db.as_uri() + "?mode=rw", uri=True)) as conn, conn:
        conn.execute("UPDATE model_configs SET context_window_tokens=100000")
        conn.executemany("INSERT INTO service_settings(setting_key,value_json,updated_at_ms) VALUES (?,?,1)",
                         [("run_compaction_reserve_tokens", "70000"), ("run_compaction_output_tokens", "45000")])
    start = monotonic()
    state = ""
    delivered = []
    for phase in ["first", "failure", "resume"]:
        if phase == "resume":
            mock.restart()
            body = "resume_action {}"
        else:
            text = "EARLY_GOAL" if phase == "first" else "CURRENT_GOAL"
            body = ('user_message_action {user_message {text:"' + text + '" message_id:"' +
                    phase + '" mode:AGENT_MODE_AGENT}}')
        request = ('run_request {conversation_id:"test" requested_model {model_id:"test-model"} ' +
                   state + ' action {' + body + '}}')
        state = ""
        expected = "context overflow after compaction" if phase == "failure" else None
        for frame, append in frames(port, phase, codec, request, expected):
            if "summary_started {" in frame:
                assert phase == "failure" and mock.started.wait(5)
                message, receipt = action("user", phase, "followup")
                append(message)
            if "context_injection_state {" in frame and "delivered {" in frame:
                delivered.append(values(frame, "injection_id")[0].decode())
            if "conversation_checkpoint_update {" in frame:
                state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
            assert "summary_completed {" not in frame
        print(mock.mode, phase, len(mock.calls), len(values(state, "turns")), delivered,
              round(monotonic() - start, 3), "seconds", flush=True)
        assert state and "self_summary_count:" not in state
        if phase == "failure":
            assert mock.retried.is_set() and delivered == [receipt]
            with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
                turn = decode(conn, codec, "ConversationTurnStructure", values(state, "turns")[-1])
                user = decode(conn, codec, "UserMessage", values(turn, "user_message")[0])
                assert values(user, "text") == [TEXT.encode()]
    key = "messages" if mock.endpoint == CHAT else "input"
    first, refused, summary, retry, resumed = [req[key] for req in mock.calls]
    assert summary == retry and TEXT not in json.dumps(summary)
    assert refused[:len(first)] == first and resumed[:len(refused)] == refused
    assert json.dumps(resumed).count(TEXT) == 1 and "UNFIT " not in json.dumps(resumed)
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        assert conn.execute("SELECT status FROM runs ORDER BY rowid").fetchall() == [
            ("completed",), ("failed",), ("completed",)]


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Mock, exercise)
