"""Exercise typed SSE errors, retry and model groups with a local mock and disposable DB."""
from base64 import b64decode
from contextlib import closing
from http.server import BaseHTTPRequestHandler
import json
import os
import sqlite3
import subprocess
from time import monotonic
from uuid import uuid4

from cursor_loopback import BASE, CHAT, RESPONSES, frames, run_cases


class Mock(BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path == self.server.endpoint
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.calls.append(req)
        case = self.server.mode
        if len(self.server.calls) == 1:
            if case == "chat_invalid":
                events = [{"error": {"type": "invalid_request_error", "code": None, "message": "reject-503"}}]
            elif case in ("chat_busy", "chat_partial"):
                events = [{"error": {"type": "overloaded_error", "code": "unknown", "message": "busy-400"}}]
                if case == "chat_partial":
                    events.insert(0, {"choices": [{"delta": {"content": "partial"}}]})
            elif case == "responses_invalid":
                events = [{"type": "response.failed", "response": {"error": {
                    "code": "invalid_prompt", "message": "reject-503"}}}]
            elif case == "responses_status":
                events = [{"type": "error", "status": 400, "code": "server_error", "message": "reject-503"}]
            else:
                events = [{"type": "error", "code": "rate_limit_exceeded", "message": "busy-400"}]
                if case == "responses_partial":
                    events.insert(0, {"type": "response.output_text.delta", "output_index": 0, "delta": "partial"})
        elif self.path == CHAT:
            events = [{"choices": [{"delta": {"content": "success"}, "finish_reason": "stop"}]}]
        else:
            events = [{"type": "response.output_text.delta", "output_index": 0, "delta": "success"},
                      {"type": "response.completed", "response": {"status": "completed"}}]
        body = "".join("data: " + json.dumps(event) + "\n\n" for event in events).encode()
        if case == "chat_http_invalid" and len(self.server.calls) == 1:
            body = json.dumps({"error": {"type": "invalid_request_error", "message": "reject-503"}}).encode()
            self.send_response(400)
        else:
            self.send_response(200)
        self.send_header("Content-Type", "application/json" if body.startswith(b"{") else "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def exercise(port, codec, mock, db, env):
    group = "alias:" + str(uuid4())
    with closing(sqlite3.connect(db.as_uri() + "?mode=rw", uri=True)) as conn, conn:
        conn.execute("""INSERT INTO model_configs
            (model_hash,display_name,model_id,model_type,base_url,api_key,tooltip_data,openai_endpoint,created_at_ms,updated_at_ms)
            SELECT 'backup','Backup','backup',model_type,base_url,api_key,tooltip_data,openai_endpoint,1,1
            FROM model_configs WHERE model_hash='test-model'""")
        conn.execute("""INSERT INTO model_aliases
            (alias_id,display_name,description,sort_order,enabled,sticky,return_mode,created_at_ms,updated_at_ms)
            VALUES (?,'Test alias','fixture',1,1,0,'new_sessions',1,1)""", (group,))
        for i, model in enumerate(["test-model", "backup"]):
            conn.execute("""INSERT INTO model_alias_targets
                (target_id,alias_id,sort_order,enabled,source_type,model_hash) VALUES (?,?,?,1,'api',?)""",
                         (str(uuid4()), group, i, model))
    request = ('run_request {conversation_id:"test" requested_model {model_id:"' + group +
               '"} action {user_message_action {user_message {text:"test message" message_id:"u" '
               'mode:AGENT_MODE_AGENT} request_context {}}}}')
    terminal = mock.mode.endswith(("invalid", "status"))
    partial = mock.mode.endswith("partial")
    def check_error(error):
        assert error["code"] == "unavailable"
        detail, = error["details"]
        assert detail["type"] == "aiserver.v1.ErrorDetails"
        protoc = codec[0]
        include = os.environ.get("PROTOC_INCLUDE", protoc.parent.parent / "include")
        decoded = subprocess.check_output([
            protoc, "-I", BASE / "protocols/cursor", "-I", include,
            "--decode=aiserver.v1.ErrorDetails", "aiserver_v1.proto",
        ], input=b64decode(detail["value"] + "===")).decode()
        assert "error: ERROR_PROVIDER_ERROR" in decoded
        assert "is_retryable: false" in decoded
        assert "should_show_immediate_error: true" in decoded
        print(mock.mode, "client error is immediate, no retry", flush=True)

    start = monotonic()
    try:
        output = [frame for frame, _ in frames(
            port, mock.mode, codec, request, "reject-503" if terminal else None, observe_error=check_error)]
    finally:
        route = [r["model"] for r in mock.calls]
        print(mock.mode, route, round(monotonic() - start, 3), "seconds", flush=True)
    assert route == (["test-model"] if terminal else
                     ["test-model", "test-model" if partial else "backup"])
    assert sum("turn_ended {" in frame for frame in output) == int(not terminal)
    assert any('text: "success"' in frame for frame in output) == (not terminal)
    if partial:
        key = "input" if mock.endpoint == RESPONSES else "messages"
        first, retry = mock.calls
        changed = {k for k in first.keys() | retry.keys() if first.get(k) != retry.get(k)}
        assert changed == {key}, changed
        before, after = first[key], retry[key]
        assert after[:len(before)] == before
        extra = after[len(before):]
        print("retry appended", extra, flush=True)
        # run/interruption.rs saves output plus exactly one continuation notice.
        assert [entry["role"] for entry in extra] == ["assistant", "user"]
        assert json.dumps(extra).count("The previous response was interrupted.") == 1
        assert "<system_reminder>" not in json.dumps(extra)
        content = extra[0]["content"]
        assert content == "partial" or (len(content) == 1 and content[0]["text"] == "partial")
        assert sum('text: "partial"' in frame for frame in output) == 1
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        assert conn.execute("SELECT status FROM runs").fetchall() == [("failed" if terminal else "completed",)]
        assert conn.execute("SELECT count(*) FROM tool_round_calls").fetchone() == (0,)


if __name__ == "__main__":
    run_cases({CHAT: ["chat_http_invalid", "chat_invalid", "chat_busy", "chat_partial"], RESPONSES: [
        "responses_invalid", "responses_status", "responses_busy", "responses_partial"]}, Mock, exercise)
