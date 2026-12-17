"""Confirm Read image delivery on either side of a manual stop in the ordered inbox."""
import base64
from contextlib import closing
import json
import re
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue172_stop import STOP
from issue473_read_image import DIGEST, PNG, Mock, binary


def exercise(port, codec, mock, db, env):
    request = ('run_request {conversation_id:"image" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Read image" '
               'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    accepted = mock.mode.endswith("-before")
    sent = []
    def reply(frame, ack):
        if binary(frame, "blob_id") != DIGEST:
            return (ack,)
        assert binary(frame, "blob_data") == PNG and not sent
        sent.append(ack)
        if accepted:
            return (ack, STOP)
        return (STOP, ack) if mock.mode.endswith("-after") else (STOP,)

    cards = 0
    for frame, append in frames(port, mock.mode, codec, request, "run was cancelled", reply_set=reply):
        if "exec_server_message {" in frame:
            uid = re.search(r"\bid: (\d+)", frame)[1]
            eid = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            data = "".join("\\%03o" % byte for byte in PNG)
            append("exec_client_message {id:" + uid + " exec_id:" + eid +
                   ' read_result {success {path:"/client/picture.png" file_size:' +
                   str(len(PNG)) + ' data:"' + data + '"}}}')
        if "read_tool_call {" in frame and "data_blob_id:" in frame:
            assert binary(frame, "data_blob_id") == DIGEST
            cards += 1
    assert len(sent) == 1 and len(mock.calls) == 1
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        [(body, failed)] = conn.execute("SELECT result_content, result_is_error FROM tool_round_calls")
    print(mock.mode, "cards", cards, "error", failed, body[:100], flush=True)
    assert bool(failed) != accepted and cards == int(accepted)
    mock.restart()
    delivered = []
    def observe(frame):
        if binary(frame, "blob_id") == DIGEST:
            assert binary(frame, "blob_data") == PNG
            delivered.append(True)
    for frame, _ in frames(port, "fresh", codec, request.replace('"start"', '"fresh"'), observe_set=observe):
        assert "exec_server_message {" not in frame
        if "conversation_checkpoint_update {" in frame:
            assert len(delivered) == int(accepted)
    assert len(mock.calls) == 2
    key = "messages" if mock.endpoint == CHAT else "input"
    last = json.dumps(mock.calls[-1][key])
    assert last.count("data:image/png;base64," + base64.b64encode(PNG).decode()) == int(accepted)
    if not accepted:
        assert "cancelled" in last
    print(mock.mode, "restart verified", flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat-before", "chat-after", "chat-missing"],
               RESPONSES: ["responses-before", "responses-after", "responses-missing"]}, Mock, exercise)
