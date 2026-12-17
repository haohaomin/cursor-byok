"""Exercise the local HTTP hop of direct Connect Run with a live model and tool exchange."""
from contextlib import closing
import gzip
from http.client import HTTPConnection
import json
import re
import secrets
import subprocess

from cursor_loopback import CHAT, LOCAL, RESPONSES, ToolModel, run_cases, tool_history
from issue244_notifications import values


class Provider(ToolModel):
    tools = [("read-probe", "Read", {"path": "/client/probe.md"}), None, None]


def direct_frames(port, uid, codec, initial, compressed=False):
    with closing(HTTPConnection(LOCAL, port, timeout=20)) as client:
        client.putrequest("POST", "/agent.v1.AgentService/Run")
        client.putheader("Content-Type", "application/connect+proto")
        client.putheader("Connect-Protocol-Version", "1")
        client.putheader("Transfer-Encoding", "chunked")
        client.putheader("X-Request-Id", uid)
        client.putheader("X-Server-Upstream-Url", "http://127.0.0.1:1")
        if compressed:
            client.putheader("Connect-Content-Encoding", "gzip")
        client.endheaders()

        def send(message):
            data = subprocess.check_output([*codec, "--encode=agent.v1.AgentClientMessage"],
                                           input=message.encode())
            if compressed:
                data = gzip.compress(data)
            wire = bytes([int(compressed)]) + len(data).to_bytes(4, "big") + data
            for chunk in (wire[:2], wire[2:5], wire[5:]):
                client.send(f"{len(chunk):x}\r\n".encode() + chunk + b"\r\n")

        def append(*messages):
            for message in messages:
                send(message)

        send(initial)
        response = client.getresponse()
        assert response.status == 200 and response.headers["Content-Type"] == "application/connect+proto"
        while True:
            header = response.read(5)
            assert len(header) == 5
            payload = response.read(int.from_bytes(header[1:], "big"))
            if header[0] == 2:
                assert json.loads(payload) == {}, payload[:128]
                break
            assert header[0] == 0
            frame = subprocess.check_output([*codec, "--decode=agent.v1.AgentServerMessage"],
                                            input=payload).decode()
            if "kv_server_message {" in frame:
                assert "set_blob_args {" in frame
                match = re.search(r"\bid: (\d+)", frame)
                send("kv_client_message {id:" + (match[1] if match else "0") + " set_blob_result {}}")
            yield frame, append


def exchange(port, codec, uid, compressed, token):
    initial = ('run_request {conversation_id:"duplex" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"' + uid + '" message_id:"' + uid +
               '" mode:AGENT_MODE_AGENT}}}}')
    turns, deltas, acks, tools = [], [], 0, 0
    for frame, send in direct_frames(port, uid, codec, initial, compressed):
        if "kv_server_message {" in frame:
            acks += 1
        if "exec_server_message {" in frame:
            assert "read_args {" in frame and "/client/probe.md" in frame and uid == "read"
            number = re.search(r"\bid: (\d+)", frame)[1]
            exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            send("exec_client_message {id:" + number + " exec_id:" + exec_id +
                 ' read_result {success {path:"/client/probe.md" content:"' + token + '"}}}')
            tools += 1
        if "text_delta {" in frame:
            deltas.extend(values(frame, "text"))
        if "conversation_checkpoint_update {" in frame:
            turns = values(frame, "turns")
    assert acks > 0 and tools == int(uid == "read") and b"".join(deltas) == b"Done"
    assert len(turns) == (1 if uid == "read" else 2)
    return acks


def exercise(port, codec, mock, db, env):
    token = secrets.token_hex(16)
    compressed = mock.mode.endswith("-gzip")
    initial = exchange(port, codec, "read", compressed, token)
    mock.restart()
    follow = exchange(port, codec, "follow", compressed, token)
    assert len(mock.calls) == 3
    results, _ = tool_history(mock, db, ("completed", "completed"))
    assert results == [("read-probe", token)]
    print(mock.mode, "one Read, 2 turns, 3 provider requests, KV confirmations", initial, follow,
          flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat", "chat-gzip"], RESPONSES: ["responses", "responses-gzip"]},
              Provider, exercise)
