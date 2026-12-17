"""Send background batches over Connect and compare real wire turns with stored blobs."""
import ast
from contextlib import closing
from http.server import BaseHTTPRequestHandler
import json
import re
import sqlite3
import subprocess

from cursor_loopback import frames, run_cases

CHAT = "/v1/chat/completions"
RESPONSES = "/v1/responses"


class Mock(BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path == self.server.endpoint
        self.server.calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        n = len(self.server.calls)
        text = f"Reply {n}"
        if self.path == CHAT:
            reply = {"choices": [{"index": 0, "delta": {"content": text}, "finish_reason": "stop"}]}
        else:
            reply = {"type": "response.completed", "response": {
                "id": f"resp_{n}", "status": "completed", "output": [
                    {"type": "message", "role": "assistant", "content": [
                        {"type": "output_text", "text": text}]}]}}
        body = ("data: " + json.dumps(reply) + "\n\n").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def batch(threads):
    notices = "".join(
        'completions {task_id:"same-task" kind:2 reason:6 title:"From project" detail:"Ready." '
        'completed_at_ms:100 tool_call_id:"same-tool" thread_id:' + json.dumps(thread) + '} '
        for thread in threads)
    return ('run_request {conversation_id:"parent" requested_model {model_id:"test-model"} '
            'action {background_task_completion_action {' + notices +
            'completions {task_id:"hidden" kind:2 reason:4 title:"Hidden" record_only:true} '
            'system_reminder:"Only on the final visible message" '
            'request_context {tools {name:"mcp_batch_lookup" provider_identifier:"batch" '
            'tool_name:"lookup" input_schema_json:"{\\"type\\":\\"object\\",\\"properties\\":{}}"}}}}}')


def values(message, field):
    return [ast.literal_eval("b" + match) for match in
            re.findall(r"^\s*" + field + r': (".*")$', message, re.M)]


def decode(db, codec, message, key):
    data, = db.execute("SELECT data FROM blobs WHERE blob_id = ?", (key,)).fetchone()
    return subprocess.check_output([*codec, "--decode=agent.v1." + message], input=data).decode()


def exercise(port, codec, mock, db, env):
    live, turns = [], []
    cases = [
        (["alpha", "alpha", "beta"], ["alpha", "beta"]),
        (["beta", "alpha"], []),
        (["gamma", "beta"], ["gamma"]),
    ]
    for index, (threads, expected) in enumerate(cases):
        updates, ended = [], 0
        for frame, _ in frames(port, f"{mock.mode}-{index}", codec, batch(threads)):
            assert "exec_server_message {" not in frame, frame[:250]
            if "user_message_appended {" in frame:
                updates.append(frame)
            if "conversation_checkpoint_update {" in frame:
                turns = values(frame, "turns")
            ended += int("turn_ended {" in frame)
        assert ended == 1
        assert [values(frame, "thread_id")[0].decode() for frame in updates] == expected
        live.extend(updates)
        assert len(mock.calls) == [1, 1, 2][index]
        print(mock.mode, threads, "appended", expected, "model requests", len(mock.calls), flush=True)

    assert len(turns) == len(live) == 3
    assert len({values(frame, "message_id")[0] for frame in live}) == 3
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        assert conn.execute("SELECT status FROM runs").fetchall() == [("completed",)] * 2
        for index, key in enumerate(turns):
            turn = decode(conn, codec, "ConversationTurnStructure", key)
            steps = values(turn, "steps")
            assert len(steps) == [0, 1, 1][index]
            if steps:
                step = decode(conn, codec, "ConversationStep", steps[0])
                assert values(step, "text") == [f"Reply {index}".encode()]
            user = decode(conn, codec, "UserMessage", values(turn, "user_message")[0])
            for field in ("message_id", "thread_id", "text", "tool_call_id", "subagent_system_reminder"):
                assert values(user, field) == values(live[index], field), field
            assert values(user, "tool_call_id") == [b"same-tool"]
            assert bool(values(user, "subagent_system_reminder")) == (index > 0)
    history = "messages" if mock.endpoint == CHAT else "input"
    first, second = mock.calls
    assert second[history][:len(first[history])] == first[history]
    assert first["tools"] == second["tools"]
    assert "mcp_batch_lookup" in json.dumps(first["tools"])
    text = json.dumps(second[history])
    for thread in ["alpha", "beta", "gamma"]:
        assert text.count("thread_id: " + thread) == 1
    assert text.count("Only on the final visible message") == 2
    assert "task_id: hidden" not in text
    print(mock.mode, "3 live and persisted turns, 2 replies, prefix and tools matched", flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Mock, exercise)
