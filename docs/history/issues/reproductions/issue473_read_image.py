"""Check a complete binary Read at the management, Cursor KV and model HTTP boundaries."""
import ast
import base64
from contextlib import closing
import hashlib
import re
import sqlite3

from cursor_loopback import BASE, CHAT, RESPONSES, ToolModel, frames, run_cases

PNG = (BASE / "apps/desktop/src/shared/assets/provider-icons/huoshan.png").read_bytes()
DIGEST = hashlib.sha256(PNG).digest()


class Mock(ToolModel):
    tools = [("picture", "Read", {"path": "/client/picture.png"}), None, None]


def binary(frame, field):
    encoded = re.search(r"^\s*" + field + r': (".*")$', frame, re.M)
    assert encoded, field
    return ast.literal_eval("b" + encoded[1])


def exercise(port, codec, mock, db, env):
    assert PNG.startswith(b"\x89PNG") and len(PNG) > 32768
    request = ('run_request {conversation_id:"image" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Read image" '
               'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    events = []

    def observe(frame):
        if binary(frame, "blob_id") == DIGEST:
            assert binary(frame, "blob_data") == PNG
            assert len(mock.calls) == 1
            events.append("image")

    for frame, append in frames(port, mock.mode, codec, request, observe_set=observe):
        if "exec_server_message {" in frame:
            assert "read_args {" in frame
            uid = re.search(r"\bid: (\d+)", frame)
            exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            data = "".join("\\%03o" % byte for byte in PNG)
            append("exec_client_message {id:" + (uid[1] if uid else "0") +
                   " exec_id:" + exec_id + ' read_result {success {path:"/client/picture.png" '
                   'file_size:' + str(len(PNG)) + ' data:"' + data + '"}}}')
            events.append("read")
        if "read_tool_call {" in frame and "result {" in frame:
            assert binary(frame, "data_blob_id") == DIGEST
            assert "exceeded_limit: true" not in frame
            events.append("card")
        if "turn_ended {" in frame:
            events.append("end")
    assert events == ["read", "image", "card", "end"], events
    assert len(mock.calls) == 2
    key = "messages" if mock.endpoint == CHAT else "input"
    before, after = [c[key] for c in mock.calls]
    assert before == after[:len(before)]
    if mock.endpoint == CHAT:
        parts, = [m["content"] for m in after if m.get("tool_call_id") == "picture"]
        url, = [p["image_url"]["url"] for p in parts if p["type"] == "image_url"]
    else:
        parts, = [m["output"] for m in after if m.get("call_id") == "picture"
                  and m.get("type") == "function_call_output"]
        url, = [p["image_url"] for p in parts if p["type"] == "input_image"]
    assert url == "data:image/png;base64," + base64.b64encode(PNG).decode()
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        blob, = conn.execute("SELECT data FROM blobs WHERE blob_id=?", (DIGEST,)).fetchone()
        assert blob == PNG
        parents = conn.execute("SELECT DISTINCT parent_blob_id FROM blob_edges "
                               "WHERE child_blob_id=? AND field_name='conversation_step.read_tool_data'",
                               (DIGEST,)).fetchall()
        assert len(parents) == 1
        assert conn.execute("SELECT status FROM runs").fetchall() == [("completed",)]
    print(mock.mode, len(PNG), events, "model and SQLite verified", flush=True)
    mock.restart()
    delivered = {}

    def collect(frame):
        digest, data = binary(frame, "blob_id"), binary(frame, "blob_data")
        assert hashlib.sha256(data).digest() == digest and digest not in delivered
        delivered[digest] = data

    restored = 0
    for frame, _ in frames(port, mock.mode + "-fresh", codec, request.replace('"start"', '"fresh"'),
                           observe_set=collect):
        assert "exec_server_message {" not in frame, "repeated Read after restart"
        if "conversation_checkpoint_update {" in frame:
            assert delivered.get(DIGEST) == PNG, "fresh client cannot load history image"
            assert parents[0][0] in delivered, "fresh client cannot load Read step"
            assert list(delivered).index(DIGEST) < list(delivered).index(parents[0][0])
            restored += 1
    assert restored and len(mock.calls) == 3
    print(mock.mode, "image acknowledged before old Read step, no repeated Read", flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Mock, exercise)
