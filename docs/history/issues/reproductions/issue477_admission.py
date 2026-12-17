"""Observe whether a rejected BidiAppend can publish or claim a local route."""
from contextlib import closing
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler
import json
import re
import sqlite3
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from threading import Event

from cursor_loopback import LOCAL, field, frames, integer, run_cases
from issue172_stop import STOP

CHAT = "/v1/chat/completions"
BIDI = "/aiserver.v1.BidiService/BidiAppend"
HEADERS = {"Content-Type": "application/proto", "x-server-upstream-url": "http://127.0.0.1:1"}
PARENT = "x-parent-request-id"
TASK = "x-parent-agent-tool-call-id"

# Invalid sequence, conversation and headers, then the headers on the valid child Run.
CASES = {
    "empty-parent": (0, "bad", {PARENT: ""}, {TASK: "task"}),
    "empty-conversation": (0, "", {PARENT: "parent"}, {PARENT: "parent"}),
    "negative-sequence": (-1, "bad", {PARENT: "parent"}, {PARENT: "parent", TASK: "task"}),
    "empty-tool": (0, "bad", {TASK: ""}, {}),
}


def tool(uid, name, args):
    return {"tool_calls": [{"index": 0, "id": uid, "type": "function",
                            "function": {"name": name, "arguments": json.dumps(args)}}]}


class Mock(BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path == CHAT
        self.server.calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        if self.server.mode in CASES:
            delta = [
                tool("task", "Task", {"description": "Inspect child", "prompt": "Review child",
                                      "subagent_type": "generalPurpose", "run_in_background": False}),
                tool("progress", "UpdateCurrentStep", {"current_step": "reviewing",
                                                      "final_summary": "review complete"}),
                {"content": "Child finished"},
                {"content": "Parent finished"},
            ][len(self.server.calls) - 1]
        else:
            delta = {"content": "Child finished"}
        event = {"choices": [{"index": 0, "delta": delta, "finish_reason":
                              "tool_calls" if "tool_calls" in delta else "stop"}]}
        data = ("data: " + json.dumps(event) + "\n\ndata: [DONE]\n\n").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def run(conv):
    return ('run_request {conversation_id:' + json.dumps(conv) +
            ' subagent_type_name:"generalPurpose" requested_model {model_id:"test-model"} '
            'action {user_message_action {user_message {text:"Review child" mode:AGENT_MODE_AGENT}}}}')


def child(port, codec, mock):
    request = field(1, b"child")

    def append(seq, text, headers):
        msg = subprocess.check_output([*codec, "--encode=agent.v1.AgentClientMessage"],
                                      input=text.encode())
        wire = field(2, request) + integer(24) + integer(seq % (1 << 64)) + field(4, msg)
        with closing(HTTPConnection(LOCAL, port, timeout=8)) as conn:
            conn.request("POST", BIDI, wire, {**HEADERS, **headers})
            response = conn.getresponse()
            return response.status, response.read().decode()

    started = Event()

    def subscribe():
        conn = HTTPConnection(LOCAL, port, timeout=10)
        conn.request("POST", "/agent.v1.AgentService/RunSSE", request, HEADERS)
        started.set()
        return conn, conn.getresponse()

    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(subscribe)
        assert started.wait(3)
        mode = mock.mode.removeprefix("direct-")
        seq, conv, headers, retry = CASES[mode]
        bad = append(seq, run(conv), headers)
        premature = False
        try:
            pending.result(timeout=0.4)
            premature = True
        except TimeoutError:
            pass
        good = append(0, run("child-conversation"), retry)
        print(mock.mode, "bad", bad, "premature SSE", premature, "retry", good)
        conn, response = pending.result(timeout=5)
        with closing(conn):
            assert bad[0] == 400 and not premature and good[0] == response.status == 200
            turns, seq, progress, answer = 0, 1, False, []
            while True:
                head = response.read(5)
                assert len(head) == 5
                payload = response.read(int.from_bytes(head[1:], "big"))
                if head[0] & 2:
                    assert json.loads(payload) == {}
                    break
                frame = subprocess.check_output([*codec, "--decode=agent.v1.AgentServerMessage"],
                                                input=payload).decode()
                if "kv_server_message {" in frame:
                    assert "set_blob_args {" in frame
                    match = re.search(r"\bid: (\d+)", frame)
                    uid = match[1] if match else "0"
                    assert append(seq, "kv_client_message {id:" + uid +
                                  " set_blob_result {}}", {})[0] == 200
                    seq += 1
                turns += int("turn_ended {" in frame)
                if "communicate_update_states_by_parent_tool_call_id {" in frame:
                    progress |= 'key: "task"' in frame and 'final_summary: "review complete"' in frame
                if 'text: "Child finished"' in frame:
                    answer.append("Child finished")
            assert turns == 1 and answer == ["Child finished"]
            if mock.mode in CASES:
                print("progress linked", progress, "expected", TASK in retry)
                assert progress == (TASK in retry)
            return answer[0]


def exercise(port, codec, mock, db, env):
    nested = mock.mode in CASES
    expected = [("child-conversation", "completed")]
    if nested:
        stop = "--stop" in sys.argv
        request = ('run_request {conversation_id:"parent-conversation" '
                   'requested_model {model_id:"test-model"} '
                   'action {user_message_action {user_message {message_id:"start" '
                   'text:"Delegate review" mode:AGENT_MODE_AGENT}}}}')
        tasks, turns, finished = 0, 0, False
        cards = 0
        error = "run was cancelled" if stop else None
        for frame, append in frames(port, "parent", codec, request, error):
            if "tool_call_completed {" in frame:
                assert 'tool_call_id: "task"' in frame
                cards += 1
            if "exec_server_message {" in frame:
                assert "subagent_args {" in frame and 'tool_call_id: "task"' in frame, frame
                assert 'prompt: "Review child"' in frame and 'model_id: "test-model"' in frame, frame
                assert 'parent_conversation_id: "parent-conversation"' in frame
                uid = re.search(r"\bid: (\d+)", frame)
                exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
                tasks += 1
                assert len(mock.calls) == 1
                answer = child(port, codec, mock)
                assert len(mock.calls) == 3
                result = ("exec_client_message {id:" + (uid[1] if uid else "0") +
                          " exec_id:" + exec_id + ' subagent_result {success {agent_id:"child-conversation" '
                          'tool_call_count:1 final_message:' + json.dumps(answer) + "}}}")
                if stop:
                    append(result, STOP)
                else:
                    append(result)
            turns += int("turn_ended {" in frame)
            finished |= 'text: "Parent finished"' in frame
        assert cards == tasks == 1
        if stop:
            assert len(mock.calls) == 3 and not finished
            expected.append(("parent-conversation", "cancelled"))
            mock.restart()
            resume = ('run_request {conversation_id:"parent-conversation" '
                      'requested_model {model_id:"test-model"} action {resume_action {}}}')
            turns = 0
            for frame, _ in frames(port, "resume-parent", codec, resume):
                assert "exec_server_message {" not in frame, "repeated Task"
                turns += int("turn_ended {" in frame)
                finished |= 'text: "Parent finished"' in frame
        assert tasks == turns == 1 and finished and len(mock.calls) == 4
        for start, end, uid in [(0, 3, "task"), (1, 2, "progress")]:
            before, after = [mock.calls[i]["messages"] for i in (start, end)]
            assert after[:len(before)] == before
            tools = [m for m in after if m["role"] == "tool"]
            assert len(tools) == 1 and tools[0]["tool_call_id"] == uid
            if uid == "task":
                assert "Child finished" in tools[0]["content"]
        expected.append(("parent-conversation", "completed"))
    else:
        child(port, codec, mock)
        assert len(mock.calls) == 1
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        saved = conn.execute("SELECT conversation_id, status FROM runs ORDER BY conversation_id, rowid").fetchall()
    print("provider requests", len(mock.calls), "runs", saved)
    assert saved == expected


if __name__ == "__main__":
    modes = list(CASES) if "--direct" not in sys.argv else ["direct-" + m for m in CASES]
    run_cases({CHAT: modes}, Mock, exercise)
