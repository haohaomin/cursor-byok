"""Compare visible MiniMax-like text with structured provider tool events, using no real keys."""
from contextlib import closing
from http.server import BaseHTTPRequestHandler
import json
import re
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue214_379_todos import arguments
from issue244_notifications import values

MESSAGES = "/v1/messages"
MARKER = "]<]minimax[>["
TEXT = "准备读取文件。" + MARKER + "<tool_call>" + MARKER + "/client/probe.tsx" + MARKER + "</tool_call>"


def stream(endpoint, number, structured):
    call = structured and number < 3
    name, args = ("TodoWrite", arguments(1)) if number == 1 else ("Read", {"path": "/client/probe.tsx"})
    uid = f"probe_{number}"
    text = "Done" if structured else TEXT
    if endpoint == CHAT:
        delta = {"tool_calls": [{"type": "function", "index": 0, "id": uid, "function": {
            "name": name, "arguments": json.dumps(args)}}]} if call else {"content": text}
        yield {"choices": [{"index": 0, "delta": delta, "finish_reason": "tool_calls" if call else "stop"}]}
    elif endpoint == RESPONSES:
        item = ({"type": "function_call", "name": name, "call_id": uid, "id": f"fc_{uid}",
                 "status": "completed", "arguments": json.dumps(args)} if call else
                {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": text}]})
        yield {"type": "response.completed", "response": {
            "id": f"resp_{uid}", "status": "completed", "output": [item]}}
    else:
        yield {"type": "message_start", "message": {"role": "assistant", "content": []}}
        block = {"type": "tool_use", "name": name, "id": uid, "input": {}} if call else {"type": "text", "text": ""}
        yield {"type": "content_block_start", "index": 0, "content_block": block}
        delta = {"type": "input_json_delta", "partial_json": json.dumps(args)} if call else {"type": "text_delta", "text": text}
        yield {"type": "content_block_delta", "index": 0, "delta": delta}
        yield {"type": "content_block_stop", "index": 0}
        yield {"type": "message_delta", "delta": {"stop_reason": "tool_use" if call else "end_turn"}}
        yield {"type": "message_stop"}


class Mock(BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path == self.server.endpoint
        self.server.calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        reply = stream(self.path, len(self.server.calls), self.server.mode.endswith("-structured"))
        body = "".join("data: " + json.dumps(e) + "\n\n" for e in reply).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def exercise(port, codec, mock, db, env):
    if mock.endpoint == MESSAGES:
        with closing(sqlite3.connect(db.as_uri() + "?mode=rw", uri=True)) as conn, conn:
            conn.execute("UPDATE model_configs SET model_type='anthropic', openai_endpoint='/v1/chat/completions'")
    structured = mock.mode.endswith("-structured")
    request = ('run_request {conversation_id:"probe" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Plan and inspect" message_id:"probe" '
               'mode:AGENT_MODE_AGENT}}}}')
    deltas, executions, todos = [], 0, 0
    for frame, send in frames(port, mock.mode, codec, request):
        if "text_delta {" in frame:
            deltas.extend(values(frame, "text"))
        if "update_todos_tool_call {" in frame and "success {" in frame:
            todos += 1
        if "exec_server_message {" in frame:
            assert structured and "read_args {" in frame and "/client/probe.tsx" in frame
            number = re.search(r"\bid: (\d+)", frame)[1]
            send('exec_client_message {id:' + number + ' exec_id:"probe_2" read_result {success '
                 '{path:"/client/probe.tsx" content:"probe-text"}}}')
            executions += 1
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        reasons = [r[0] for r in conn.execute("SELECT finish_reason FROM llm_calls ORDER BY provider_call_index")]
        tools = conn.execute("SELECT name, result_is_error FROM tool_round_calls ORDER BY call_id").fetchall()
        assert conn.execute("SELECT status FROM runs").fetchall() == [("completed",)]
    assert b"".join(deltas).decode() == ("Done" if structured else TEXT)
    assert tools == ([("TodoWrite", 0), ("Read", 0)] if structured else [])
    assert executions == todos == int(structured)
    assert reasons == ["tool_use"] * (2 if structured else 0) + ["stop"]
    assert len(mock.calls) == len(reasons)
    if structured:
        assert "probe-text" in json.dumps(mock.calls[-1])
    print(mock.mode, reasons, tools, flush=True)


if __name__ == "__main__":
    run_cases({endpoint: [kind + "-text", kind + "-structured"]
               for endpoint, kind in [(CHAT, "chat"), (RESPONSES, "responses"), (MESSAGES, "messages")]},
              Mock, exercise)
