"""Exercise partial windows and terminal reads without accessing real files."""
import json
import re

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases, tool_history

FILE = "/client/four.txt"
WINDOW = dict(path=FILE, offset=2, limit=2)
POLL = dict(task_id="340173", block_until_ms=0)
END = "---\nstatus: succeeded\n---\nstdout\n---\nexit_code: 7\nelapsed_ms: 19\n---\n"
CASES = [
    ("short", "Read", WINDOW, "second", 4),
    ("tail", "Read", dict(path=FILE, offset=-3), "third\nfourth", 4),
    ("no_window", "Read", dict(path=FILE), "first", 4),
    ("working", "Await", POLL, "---\nstatus: running\n---\n", 12),
    ("apparent_end", "Await", POLL, END, 12),
    ("two", "Read", WINDOW, "second\nthird", 4),
    ("blank", "Read", dict(path=FILE, offset=4, limit=1), "", 4),
    ("clamp", "Read", dict(path=FILE, offset=3, limit=20), "third\nfourth", 4),
    ("done", "Await", POLL, END, 9),
]


class Mock(ToolModel):
    def log_message(self, *_):
        pass

    tools = [(uid, tool, args) for uid, tool, args, _, _ in CASES]


def exercise(port, codec, mock, db, env):
    request = ('run_request {conversation_id:"read" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Inspect" message_id:"start" '
               'mode:AGENT_MODE_AGENT} request_context {env {terminals_folder:"/client"}}}}}')
    cards = []
    reads = 0
    for frame, append in frames(port, mock.mode, codec, request):
        if "exec_server_message {" in frame:
            uid, tool, _, body, total = CASES[reads]
            path = FILE if tool == "Read" else "/client/340173.txt"
            assert "read_args {" in frame and path in frame, frame
            number = re.search(r"\bid: (\d+)", frame)
            exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            response = "exec_client_message {id:" + (number[1] if number else "0") + " exec_id:" + exec_id
            response += " read_result {success {path:" + json.dumps(path) + " content:" + json.dumps(body)
            if tool == "Read":
                response += " range_applied:true"
            append(response + " total_lines:" + str(total) + "}}}")
            reads += 1
        if ("read_tool_call {" in frame or "await_tool_call {" in frame) and "result {" in frame:
            cards.append(frame)
    seen, saved = tool_history(mock, db)
    print(mock.mode, "model", seen, "errors", [r[2] for r in saved], flush=True)
    assert len(mock.calls) == len(CASES) + 1 and reads == len(cards) == len(CASES)
    assert [r[2] for r in saved] == [1]*5 + [0]*4
    assert all("error {" in card for card in cards[:5])
    assert all("success {" in card for card in cards[5:])
    assert [r[1] for r in seen[5:8]] == [case[3] for case in CASES[5:8]]
    assert "start_line: 3" in cards[7] and "end_line: 4" in cards[7]
    assert "exit_code: 7" in cards[8] and json.loads(seen[-1][1])["exit_code"] == 7
    assert [r[0] for r in saved] == [case[0] for case in CASES]


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Mock, exercise)
