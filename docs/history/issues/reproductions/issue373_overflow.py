"""Automatic compaction on a structured SSE error, then failure, restart and Resume."""
from contextlib import closing
from http.server import BaseHTTPRequestHandler
import json
import sqlite3
import sys
from time import monotonic

from cursor_loopback import CHAT, RESPONSES, frames, run_cases


class Mock(BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path == self.server.endpoint
        calls = self.server.calls
        calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        step = len(calls)
        chat = self.path == CHAT
        if step in (2, 4):
            error = {"type": "invalid_request_error",
                     "code": "context_length_exceeded" if step == 2 else "invalid_prompt",
                     "message": "input refused" if step == 2 else "after-summary"}
            if chat:
                events = [{"error": error}]
            else:
                events = [{"type": "response.failed", "response": {
                    "instructions": "SENSITIVE_FIXTURE", "error": error}}]
            if step == 2 and "status" in self.server.mode:
                events[0]["status"] = 400
        else:
            text = {1: "PREVIOUS_RESULT", 3: "DURABLE_SUMMARY", 5: "RESUMED"}[step]
            if chat:
                events = [{"choices": [{"delta": {"content": text}, "finish_reason": "stop"}]}]
            else:
                events = [{"type": "response.output_text.delta", "output_index": 0, "delta": text},
                          {"type": "response.completed", "response": {"status": "completed"}}]
        body = "".join("data: " + json.dumps(event) + "\n\n" for event in events).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    start = monotonic()
    checkpoint = ""
    for phase in ["first", "failure", "resume"]:
        if phase == "resume":
            mock.restart()
            action = "resume_action {}"
        else:
            text = "EARLY_GOAL" if phase == "first" else "CURRENT_GOAL"
            action = ('user_message_action {user_message {text:"' + text + '" message_id:"' +
                      phase + '" mode:AGENT_MODE_AGENT}}')
        req = ('run_request {conversation_id:"test" requested_model {model_id:"test-model"} ' +
               checkpoint + ' action {' + action + '}}')
        order = []
        checkpoint = ""
        errors = []
        expected = None
        if phase == "failure":
            expected = "input refused" if "--before" in sys.argv else "after-summary"
        for frame, _ in frames(port, phase, codec, req, expected, observe_error=errors.append):
            if "conversation_checkpoint_update {" in frame:
                checkpoint = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
                if "self_summary_count: 1" in checkpoint:
                    order.append("saved")
            if "summary_started {" in frame:
                order.append("start")
            if "summary_completed {" in frame:
                order.append("complete")
            if "turn_ended {" in frame:
                order.append("ended")
        print(mock.mode, phase, len(mock.calls), order, round(monotonic() - start, 3), "seconds", flush=True)
        assert checkpoint and "SENSITIVE_FIXTURE" not in json.dumps(errors)
        if phase == "failure":
            assert len(errors) == 1
            if "--before" in sys.argv:
                assert len(mock.calls) == 2 and "start" not in order
                return
            assert order.count("start") == order.count("complete") == 1
            assert order.index("start") < order.index("saved") < order.index("complete")
            assert "self_summary_count: 1" in checkpoint
        else:
            assert order.count("ended") == 1 and "start" not in order
    key = "messages" if mock.endpoint == CHAT else "input"
    first, refused, summary, failed, resumed = [r[key] for r in mock.calls]
    assert refused[:len(first)] == first
    assert all(token in json.dumps(summary) for token in ["EARLY_GOAL", "PREVIOUS_RESULT"])
    assert "CURRENT_GOAL" not in json.dumps(summary)
    assert resumed[:len(failed)] == failed
    assert all(token in json.dumps(failed) for token in ["DURABLE_SUMMARY", "CURRENT_GOAL"])
    assert all(token not in json.dumps(resumed) for token in ["PREVIOUS_RESULT", "EARLY_GOAL"])
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        assert conn.execute("SELECT status FROM runs ORDER BY rowid").fetchall() == [
            ("completed",), ("failed",), ("completed",)]


if __name__ == "__main__":
    run_cases({CHAT: ["chat", "chat-status"], RESPONSES: ["responses", "responses-status"]}, Mock, exercise)
