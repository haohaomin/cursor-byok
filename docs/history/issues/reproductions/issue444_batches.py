"""A rejected automatic summary must be split without losing a completed Read."""
from contextlib import closing
import json
import random
import re
import sqlite3
from time import monotonic

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases

MARKERS = ["ORIGINAL_GOAL", "READ_HEAD", "READ_TAIL"]
PAYLOAD = "".join(random.Random(444).choices("XYZ", k=12000))
DATA = "READ_HEAD" + PAYLOAD + "READ_TAIL"


class Model(ToolModel):
    tools = [("read_once", "Read", {"path": "/client/progress.txt"})]

    def do_POST(self):
        calls = self.server.calls
        if len(calls) < 2:
            return super().do_POST()
        assert self.path == self.server.endpoint
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        calls.append(req)
        wire = json.dumps(req[self.server.key])
        if len(calls) in (3, 4):
            # Both the ordinary request and the first summary batch exceed
            # the simulated provider limit. No overflow clue in the prose.
            code = "context_length_exceeded" if len(calls) == 3 else "model_max_prompt_tokens_exceeded"
            events = [{"type": "error", "code": code, "message": "input refused"}]
        else:
            # Only carry information actually visible to this call. Keep no
            # model-side memory of the previous batch or the rejected input.
            if "CURRENT_TASK" in wire:
                reply = "CONTINUED" if all(m in wire for m in MARKERS) else "MISSING"
            else:
                reply = "remembered: " + " ".join(m for m in MARKERS if m in wire)
            if self.path == CHAT:
                events = [{"choices": [{"delta": {"content": reply}, "finish_reason": "stop"}]}]
            else:
                events = [{"type": "response.output_text.delta", "output_index": 0, "delta": reply},
                          {"type": "response.completed", "response": {"status": "completed"}}]
        data = "".join("data: " + json.dumps(event) + "\n\n" for event in events).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    start = monotonic()
    mock.key = "messages" if mock.endpoint == CHAT else "input"
    state = ""
    reads = summaries = continued = 0
    for goal in ["ORIGINAL_GOAL", "CURRENT_TASK"]:
        req = ('run_request {conversation_id:"test" requested_model {model_id:"test-model"} ' +
               state + ' action {user_message_action {user_message {text:"' + goal +
               '" message_id:"' + goal + '" mode:AGENT_MODE_AGENT}}}}')
        for frame, append in frames(port, goal, codec, req):
            if "exec_server_message {" in frame:
                assert "read_args {" in frame and goal == "ORIGINAL_GOAL" and reads == 0
                uid = re.search(r"\bid: (\d+)", frame)
                exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
                append("exec_client_message {id:" + (uid[1] if uid else "0") + " exec_id:" + exec_id +
                       ' read_result {success {path:"/client/progress.txt" total_lines:1 content:' +
                       json.dumps(DATA) + "}}}")
                reads += 1
            if "conversation_checkpoint_update {" in frame:
                state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
            summaries += int("summary_completed {" in frame)
            continued += int('text: "CONTINUED"' in frame)
    wires = [json.dumps(req[mock.key]) for req in mock.calls]
    parts = wires[4:-1]
    fragments = ["".join(re.findall("[XYZ]{5,}", part)) for part in parts]
    counts = list(map(len, fragments))
    print(mock.mode, len(wires), "calls, split", counts, "reads", reads, "summaries", summaries,
          "continued", continued, round(monotonic() - start, 3), "seconds", flush=True)
    assert reads == summaries == continued == 1
    assert DATA in wires[3] and len(parts) >= 2 and max(counts) < len(PAYLOAD)
    assert "".join(fragments) == PAYLOAD
    assert "CURRENT_TASK" not in "".join(parts) and "ORIGINAL_GOAL" in parts[0]
    assert "READ_TAIL" not in parts[0] and "READ_TAIL" in "".join(parts[1:])
    assert all(wires[-1].count(m) == 1 for m in MARKERS)
    assert not re.search("[XYZ]{20,}", wires[-1]) and "self_summary_count: 1" in state
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        assert conn.execute("SELECT call_id,result_is_error FROM tool_round_calls").fetchall() == [("read_once", 0)]


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Model, exercise)
