"""Reproduce #172 with fresh token values and a streaming, history-only echo provider."""
from contextlib import closing
import json
import re
import secrets
import sqlite3
import threading

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases, tool_history
from issue244_notifications import decode, values


class Echo(ToolModel):
    tools = [("find-code", "Read", {"path": "/client/code.txt"})]

    def do_POST(self):
        if not self.server.calls:
            return super().do_POST()
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.calls.append(request)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()

        def emit(event):
            self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())
            self.wfile.flush()

        if len(self.server.calls) == 2:
            token = "live-" + secrets.token_hex(12)
            if self.path == CHAT:
                emit({"choices": [{"index": 0, "delta": {"content": token}}]})
            else:
                emit({"type": "response.output_text.delta", "output_index": 0, "delta": token})
            # Hold the incomplete response until the next model request arrives.
            self.server.release.wait(15)
            return
        self.server.release.set()
        history = json.dumps(request["messages" if self.path == CHAT else "input"])
        tokens = re.findall(r"(?:read|live)-[a-f0-9]{24}", history)
        reply = "recalled " + " ".join(tokens)
        if self.path == CHAT:
            emit({"choices": [{"index": 0, "delta": {"content": reply}, "finish_reason": "stop"}]})
        else:
            emit({"type": "response.completed", "response": {
                "id": "echo", "status": "completed", "output": [{"type": "message", "role": "assistant",
                "content": [{"type": "output_text", "text": reply}]}]}})


def exercise(port, codec, mock, db, env):
    mock.release = threading.Event()
    read = "read-" + secrets.token_hex(12)
    live = None
    request = ('run_request {conversation_id:"recall" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Read, print a code and wait" '
               'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    turns, deltas = [], []
    stopping = mock.mode.endswith(("-stop", "-stale", "-restart"))
    expected_error = "run was cancelled" if stopping else None
    follow = ('user_message_action {user_message {text:"Repeat both codes" '
              'message_id:"repeat" mode:AGENT_MODE_AGENT}}')
    before_stop = None
    try:
        for frame, append in frames(port, mock.mode, codec, request, expected_error):
            if "exec_server_message {" in frame:
                assert "read_args {" in frame and "/client/code.txt" in frame
                uid = re.search(r"\bid: (\d+)", frame)[1]
                eid = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
                append("exec_client_message {id:" + uid + " exec_id:" + eid +
                       ' read_result {success {path:"/client/code.txt" content:"' + read + '"}}}')
            if "text_delta {" in frame:
                text = values(frame, "text")[0].decode()
                deltas.append(text)
                if live is None and re.fullmatch("live-[a-f0-9]{24}", text):
                    live = text
                    action = "cancel_action {}" if stopping else follow
                    append("conversation_action {" + action + "}")
            if "conversation_checkpoint_update {" in frame:
                turns = values(frame, "turns")
                if live is None:
                    before_stop = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
        if stopping:
            state = ""
            if mock.mode.endswith("-restart"):
                mock.restart()
            if mock.mode.endswith(("-stale", "-restart")):
                assert before_stop and values(before_stop, "turns")
                state = before_stop
            request = ('run_request {conversation_id:"recall" requested_model {model_id:"test-model"} '
                       + state + ' action {' + follow + '}}')
            turns = []
            for frame, _ in frames(port, mock.mode + "-again", codec, request):
                assert "exec_server_message {" not in frame, "completed Read executed twice"
                if "text_delta {" in frame:
                    deltas.append(values(frame, "text")[0].decode())
                if "conversation_checkpoint_update {" in frame:
                    turns = values(frame, "turns")
    finally:
        mock.release.set()
    assert live and len(mock.calls) == 3, (deltas, len(mock.calls))
    answer = "recalled " + read + " " + live
    assert "".join(deltas) == live + answer, deltas
    statuses = ("cancelled", "completed") if stopping else ("completed",)
    seen, _ = tool_history(mock, db, statuses)
    assert seen == [("find-code", read)]
    assert len(turns) == 2
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        for index, raw in enumerate(turns):
            turn = decode(conn, codec, "ConversationTurnStructure", raw)
            user = decode(conn, codec, "UserMessage", values(turn, "user_message")[0])
            assert values(user, "message_id") == [[b"start"], [b"repeat"]][index]
            steps = [decode(conn, codec, "ConversationStep", k) for k in values(turn, "steps")]
            print(mock.mode, "turn", index, "step count", len(steps), flush=True)
            if index == 0:
                assert len(steps) == 2 and read in steps[0] and live in steps[1], steps
            else:
                assert len(steps) == 1 and answer in steps[0], steps
    print(mock.mode, "both random codes recovered solely from model input", flush=True)


if __name__ == "__main__":
    cases = ["", "-stop", "-stale", "-restart"]
    run_cases({CHAT: ["chat" + case for case in cases],
               RESPONSES: ["responses" + case for case in cases]}, Echo, exercise)
