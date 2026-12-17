"""Local cursor-server, disposable model configuration and Connect framing for issue checks."""
from contextlib import closing, contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import shutil
import socket
import sqlite3
import subprocess
import tempfile
import threading
import time

BASE = Path(__file__).resolve().parents[4]
SERVER = BASE / "target/debug/cursor-server"
LOCAL = "127.0.0.1"


def integer(value):
    return bytes([value]) if value < 128 else bytes([128 | (value & 127)]) + integer(value >> 7)


def field(number, data):
    return integer(8 * number + 2) + integer(len(data)) + data


def frames(port, mode, codec, run_request, expected_error=None, *, queued=(), initial_seq=0, observe_set=None, observe_error=None,
           parent_headers=None, reply_set=None):
    request = field(1, mode.encode())

    def post(client, path, body, headers=None):
        client.request("POST", path, body, {"Content-Type": "application/proto",
                                            "x-server-upstream-url": "http://127.0.0.1:1",
                                            **(headers or {})})
        response = client.getresponse()
        assert response.status == 200, response.status
        return response

    seq = initial_seq

    def append(message, *following, order=None):
        nonlocal seq
        # Send later sequence numbers first so the ordered inbox releases the
        # supplied messages together, in the caller's logical order.
        batch = (message, *following)
        for index in order if order is not None else reversed(range(len(batch))):
            data = subprocess.check_output([*codec, "--encode=agent.v1.AgentClientMessage"],
                                           input=batch[index].encode())
            wire = field(2, request) + integer(24) + integer(seq + index) + field(4, data)
            with closing(HTTPConnection(LOCAL, port, timeout=10)) as client:
                post(client, "/aiserver.v1.BidiService/BidiAppend", wire, parent_headers if seq + index == 0 else None).read()
        seq += len(batch)

    if queued:
        # Publish the model route first. A missing heartbeat at sequence zero
        # holds the Run and follow-ups until the ordered inbox has all of them.
        append("client_heartbeat {}", run_request, *queued, order=[*range(1, 2 + len(queued)), 0])
    else:
        append(run_request)
    with closing(HTTPConnection(LOCAL, port, timeout=60)) as client:
        response = post(client, "/agent.v1.AgentService/RunSSE", request)
        while True:
            head = response.read(5)
            assert len(head) == 5, "missing Connect end frame"
            payload = response.read(int.from_bytes(head[1:], "big"))
            if head[0] & 2:
                if expected_error:
                    error = json.loads(payload).get("error")
                    assert error and expected_error in error["message"], payload
                    if observe_error:
                        observe_error(error)
                else:
                    assert json.loads(payload) == {}, payload
                break
            frame = subprocess.check_output([*codec, "--decode=agent.v1.AgentServerMessage"],
                                            input=payload).decode()
            if "kv_server_message {" in frame:
                assert "set_blob_args {" in frame
                if observe_set:
                    observe_set(frame)
                match = re.search(r"\bid: (\d+)", frame)
                uid = match[1] if match else "0"
                ack = "kv_client_message {id:" + uid + " set_blob_result {}}"
                append(*(reply_set(frame, ack) if reply_set else (ack,)))
                continue
            yield frame, append


@contextmanager
def server_process(root, port, env):
    server = None

    def stop(abrupt=False):
        if server is not None:
            if abrupt:
                server.kill()
            else:
                server.terminate()
            server.wait(timeout=10)

    def restart(*, abrupt=False):
        nonlocal server
        stop(abrupt)
        server = subprocess.Popen([SERVER], cwd=root, env=env, stdout=subprocess.DEVNULL)
        for _ in range(150):
            assert server.poll() is None
            try:
                with socket.create_connection((LOCAL, port), timeout=0.5):
                    return
            except OSError:
                time.sleep(0.1)
        raise RuntimeError("server startup timeout")

    try:
        restart()
        yield restart
    finally:
        stop()


def run(root, codec, endpoint, mode, handler, exercise):
    db = root / "test.db"
    with socket.socket() as sock:
        sock.bind((LOCAL, 0))
        port = sock.getsockname()[1]
    env = dict(HOME=str(root), TMPDIR=str(root), PATH=os.environ["PATH"],
               CURSOR_LISTEN_ADDR=f"{LOCAL}:{port}", CURSOR_DATABASE_URL="sqlite://" + str(db),
               HTTP_PROXY="http://127.0.0.1:1", HTTPS_PROXY="http://127.0.0.1:1", NO_PROXY=LOCAL)
    with ThreadingHTTPServer((LOCAL, 0), handler) as mock:
        mock.endpoint, mock.mode, mock.calls = endpoint, mode, []
        threading.Thread(target=mock.serve_forever, daemon=True).start()
        try:
            with server_process(root, port, env) as restart:
                mock.restart = restart
                with closing(sqlite3.connect(db.as_uri() + "?mode=rw", uri=True)) as conn, conn:
                    conn.execute("""INSERT INTO model_configs (
                        model_hash,display_name,model_id,model_type,base_url,api_key,
                        tooltip_data,openai_endpoint,created_at_ms,updated_at_ms)
                        VALUES ('test-model','Test','test-model','openai',?,'test-only',
                        'fixture',?,1,1)""", (f"http://{LOCAL}:{mock.server_port}/v1", endpoint))
                exercise(port, codec, mock, db, env)
        finally:
            mock.shutdown()
    for listener in [port, mock.server_port]:
        with socket.socket() as sock:
            assert sock.connect_ex((LOCAL, listener)) != 0


def run_cases(cases, handler, exercise):
    protoc = Path(os.environ.get("PROTOC") or shutil.which("protoc") or "protoc").resolve()
    include = Path(os.environ.get("PROTOC_INCLUDE", protoc.parent.parent / "include"))
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        desc = root / "agent.desc"
        subprocess.run([protoc, "-I", BASE / "protocols/cursor", "-I", include, "--include_imports",
                        f"--descriptor_set_out={desc}", "agent_v1.proto"], check=True)
        for endpoint, modes in cases.items():
            for mode in modes:
                (root / mode).mkdir()
                run(root / mode, [protoc, f"--descriptor_set_in={desc}"], endpoint, mode, handler, exercise)


CHAT, RESPONSES = "/v1/chat/completions", "/v1/responses"


class ToolModel(BaseHTTPRequestHandler):
    def reply_frames(self, reply):
        yield reply

    def do_POST(self):
        assert self.path == self.server.endpoint
        self.server.calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        index = len(self.server.calls) - 1
        # None ends one response when the next call belongs to another Run.
        done = index == len(self.tools) or self.tools[index] is None
        if not done:
            uid, name, args = self.tools[index]
            fn = {"name": name, "arguments": json.dumps(args)}
        if self.path == CHAT:
            delta = {"content": "Done"} if done else {"tool_calls": [
                {"index": 0, "id": uid, "type": "function", "function": fn}]}
            reply = {"choices": [{"index": 0, "delta": delta,
                                  "finish_reason": "stop" if done else "tool_calls"}]}
        else:
            item = ({"type": "message", "role": "assistant",
                     "content": [{"type": "output_text", "text": "Done"}]} if done else
                    {"type": "function_call", "id": f"fc_{index}", "call_id": uid,
                     "status": "completed", **fn})
            reply = {"type": "response.completed", "response": {
                "id": f"resp_{index}", "status": "completed", "output": [item]}}
        body = "".join("data: " + json.dumps(frame) + "\n\n" for frame in self.reply_frames(reply)).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def tool_history(mock, db, statuses=("completed",)):
    key = "messages" if mock.endpoint == CHAT else "input"
    for before, after in zip(mock.calls, mock.calls[1:]):
        assert after[key][:len(before[key])] == before[key]
    last = mock.calls[-1][key]
    if mock.endpoint == CHAT:
        seen = [(m["tool_call_id"], m["content"]) for m in last if m.get("role") == "tool"]
    else:
        seen = [(m["call_id"], m["output"]) for m in last if m.get("type") == "function_call_output"]
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        saved = conn.execute(
            "SELECT call_id, result_content, result_is_error FROM tool_round_calls "
            "JOIN tool_rounds USING (round_id) ORDER BY base_checkpoint_id, call_index"
        ).fetchall()
        actual = conn.execute("SELECT status FROM runs ORDER BY rowid").fetchall()
        assert [s for s, in actual] == list(statuses), actual
    assert [r[:2] for r in saved] == seen
    return seen, saved
