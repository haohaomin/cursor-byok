"""One completed Write, one deferred Write and one live Read at the manual stop boundary."""
from contextlib import closing
from hashlib import sha256
from http.server import BaseHTTPRequestHandler
import json
import re
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases, tool_history
from issue172_stop import ROOT, STOP
from issue244_notifications import decode, values
from issue296_endings import raw


class Batch(BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path == self.server.endpoint
        self.server.calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        calls = self.server.tools if len(self.server.calls) == 1 else []
        if self.path == CHAT:
            tools = [{"index": index, "id": uid, "type": "function",
                      "function": {"name": name, "arguments": json.dumps(args)}}
                     for index, (uid, name, args) in enumerate(calls)]
            delta = {"tool_calls": tools} if tools else {"content": "Done"}
            reply = {"choices": [{"index": 0, "delta": delta,
                                  "finish_reason": "tool_calls" if tools else "stop"}]}
        else:
            out = [{"type": "function_call", "id": "fc_" + uid, "call_id": uid,
                    "name": name, "arguments": json.dumps(args), "status": "completed"}
                   for uid, name, args in calls]
            reply = {"type": "response.completed", "response": {"id": "batch-" + str(len(self.server.calls)),
                     "status": "completed", "output": out or [
                         {"type": "message", "role": "assistant",
                          "content": [{"type": "output_text", "text": "Done"}]}]}}
        body = ("data: " + json.dumps(reply) + "\n\n").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def exercise(port, codec, mock, db, env):
    path = db.parent / "original.txt"
    before, after = "old\n", "first edit\n"
    path.write_bytes(before.encode())
    mock.tools = [("edit", "Write", dict(path=str(path), contents=after)),
                  ("deferred", "Write", dict(path=str(path), contents="forbidden replacement\n")),
                  ("pending", "Read", dict(path=str(db.parent / "pending.txt")))]
    request = ROOT + ('action {user_message_action {user_message {text:"Edit twice and read" '
                      'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    executed, cards, aborted = [], [], []
    staged = None
    write_reply = None
    for frame, append in frames(port, mock.mode, codec, request, "run was cancelled"):
        if "conversation_checkpoint_update {" in frame and "pending_tool_calls:" in frame:
            staged = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
        if "exec_server_message {" in frame:
            uid = re.search(r"\bid: (\d+)", frame)[1]
            eid = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            prefix = "exec_client_message {id:" + uid + " exec_id:" + eid
            if "pending.txt" in frame:
                executed.append("pending")
                pending_id = uid
                continue
            assert raw(frame, "path").decode() == str(path)
            if "read_args {" in frame:
                assert "before" not in executed, "second write started after stop"
                executed.append("before")
                append(prefix + ' read_result {success {path:' + json.dumps(str(path)) +
                       ' content:' + json.dumps(before) + '}}}')
            else:
                assert "write_args {" in frame and raw(frame, "file_text").decode() == after
                executed.append("write")
                path.write_bytes(after.encode())
                write_reply = (prefix + ' write_result {success {path:' + json.dumps(str(path)) +
                               ' file_content_after_write:' + json.dumps(after) + '}}}')
        if staged and write_reply:
            append(write_reply, STOP)
            write_reply = None
        if "exec_server_control_message {" in frame and "abort {" in frame:
            aborted.append(re.search(r"\bid: (\d+)", frame)[1])
        if "tool_call_completed {" in frame:
            cards.append(raw(frame, "call_id").decode())
    print(mock.mode, executed, cards, aborted, flush=True)
    assert sorted(executed) == ["before", "pending", "write"]
    assert sorted(cards) == ["deferred", "edit", "pending"] and aborted == [pending_id]
    assert len(mock.calls) == 1 and staged
    mock.restart()
    followup = mock.mode.endswith("followup")
    supplied = staged if followup or mock.mode.endswith("stale") else ""
    action = ('action {user_message_action {user_message {text:"Review the first edit" '
              'message_id:"review" mode:AGENT_MODE_AGENT}}}' if followup else 'action {resume_action {}}')
    checkpoint = ""
    received = {}

    def observe(frame):
        digest, data = raw(frame, "blob_id"), raw(frame, "blob_data")
        assert digest == sha256(data).digest() and digest not in received
        received[digest] = data

    for frame, _ in frames(port, "resume", codec, ROOT + supplied + action + "}", observe_set=observe):
        assert "exec_server_message {" not in frame, frame[:500]
        if "conversation_checkpoint_update {" in frame:
            checkpoint = frame
            for field in ("turns", "initial_content", "content", "root_prompt_messages_json"):
                assert set(values(frame, field)) <= set(values(supplied, field)) | received.keys(), (field, mock.mode)
    assert len(mock.calls) == 2 and path.read_bytes() == after.encode()
    _, saved = tool_history(mock, db, ("cancelled", "completed"))
    assert [(uid, failed) for uid, _, failed in saved] == [("edit", 0), ("deferred", 1), ("pending", 1)]
    assert checkpoint.count("file_states_v2 {") == 1
    assert raw(checkpoint, "initial_content") == sha256(before.encode()).digest()
    file = checkpoint.split("file_states_v2 {")[1].split("\n  }")[0]
    assert raw(file, "content") == sha256(after.encode()).digest()
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        turn_id, *later = values(checkpoint, "turns")
        assert len(later) == int(followup)
        if followup:
            next_turn = decode(conn, codec, "ConversationTurnStructure", later[0])
            user = decode(conn, codec, "UserMessage", raw(next_turn, "user_message"))
            assert raw(user, "message_id") == b"review" and "tool_call_id" not in next_turn
            assert json.dumps(mock.calls[-1]).count("Review the first edit") == 1
        turn = decode(conn, codec, "ConversationTurnStructure", turn_id)
        steps = [decode(conn, codec, "ConversationStep", ref) for ref in values(turn, "steps")]
        ids = [raw(step, "tool_call_id").decode() for step in steps if "tool_call {" in step]
        assert sorted(ids) == sorted(cards), ids
        edited = next(step for step in steps if 'tool_call_id: "edit"' in step)
        assert "success {" in edited and "first edit" in edited
    print(mock.mode, "resume: one edit, two cancelled calls, original and changed snapshots", flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat-local", "chat-stale", "chat-followup"],
               RESPONSES: ["responses-local", "responses-stale", "responses-followup"]}, Batch, exercise)
