"""Check #300 using a real child process and isolated Cursor Shell completion methods."""
from contextlib import closing
import json
import re
import sqlite3
from pathlib import Path
import subprocess
import sys
import time

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases, tool_history


def now():
    return time.time_ns() // 1_000_000


class Mock(ToolModel):
    def do_POST(self):
        model = self.server
        self.tools = [] if model.mode == "notify" else [
            ("observe", "Await", {"task_id": "340173", "block_until_ms": 15000})]
        if len(model.calls) < len(self.tools):
            model.wait_at = now()
        else:
            model.resume_at = now()
        super().do_POST()


def exercise(port, codec, mock, db, env):
    root, mode = db.parent, mock.mode
    command = ["node", str(Path(__file__).with_name("issue300_writer.mjs")), str(root), mode]
    with subprocess.Popen(command, cwd=root, stdout=subprocess.PIPE, text=True, env=env) as writer:
        observe(port, codec, mock, db, writer)


def observe(port, codec, mock, db, writer):
    mode = mock.mode
    assert json.loads(writer.stdout.readline())["ready"]
    folder = db.parent / "terminals"
    terminal = folder / "340173.txt"
    result = None
    if mode == "notify":
        result = json.loads(writer.stdout.readline())
        info = result["event"]["payload"]
        assert info["status"] == "success" and info["shellEnd"]["code"] == 0
        action = ('background_task_completion_action {completions {task_id:"' + info["taskId"] +
                  '" kind:BACKGROUND_TASK_KIND_SHELL status:BACKGROUND_TASK_STATUS_SUCCESS title:' +
                  json.dumps(info["title"]) + ' output_path:' + json.dumps(info["outputPath"]) +
                  ' tool_call_id:' + json.dumps(info["toolCallId"]) +
                  ' reason:BACKGROUND_TASK_COMPLETION_REASON_TASK_FINISHED}}')
    else:
        action = ('user_message_action {user_message {text:"Observe shell" message_id:"start" '
                  'mode:AGENT_MODE_AGENT} request_context {env {terminals_folder:' +
                  json.dumps(str(folder)) + '}}}')
    sent = now()
    request = ('run_request {conversation_id:"issue300" requested_model {model_id:"test-model"} '
               'conversation_state {mode:AGENT_MODE_AGENT} action {' + action + '}}')
    turns, reads, answer = 0, 0, None
    cards = []
    for frame, append in frames(port, mode, codec, request):
        if "request_context_args {" in frame:
            assert mode == "notify"
            uid = re.search(r"\bid: (\d+)", frame)
            append("exec_client_message {id:" + (uid[1] if uid else "0") +
                   " request_context_result {success {request_context {}}}}")
        elif "exec_server_message {" in frame:
            assert "read_args {" in frame and str(terminal) in frame, frame
            uid = re.search(r"\bid: (\d+)", frame)
            exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            data = terminal.read_bytes()
            reads += 1
            append("exec_client_message {id:" + (uid[1] if uid else "0") +
                   " exec_id:" + exec_id + " read_result {success {file_size:" +
                   str(len(data)) + " content:" + json.dumps(data.decode()) + "}}}")
        if "await_tool_call {" in frame and "result {" in frame:
            cards.append(frame)
        turns += int("turn_ended {" in frame)
        if 'text: "Done"' in frame and answer is None:
            answer = now()
    assert turns == 1 and answer is not None
    if result is None:
        result = json.loads(writer.stdout.readline())
    assert writer.wait(timeout=5) == 0
    assert len(mock.calls) == (1 if mode == "notify" else 2)
    messages = mock.calls[-1]["messages" if mock.endpoint == CHAT else "input"]
    tools, _ = tool_history(mock, db)
    assert len(tools) == (0 if mode == "notify" else 1)
    observed = tools[0][1] if tools else "notification"
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        saved = conn.execute("SELECT call_id, name, result_is_error FROM tool_round_calls").fetchall()
    print(mock.endpoint, mode, dict(reads=reads, exit_to_enqueue=result["enqueuedAt"]-result["exitAt"],
          exit_to_model=mock.resume_at-result["exitAt"], exit_to_text=answer-result["exitAt"],
          dispatch_to_model=mock.resume_at-sent, wait=mock.resume_at-getattr(mock,"wait_at",sent),
          cards=len(cards), saved=saved), flush=True)
    if mode == "notify":
        assert reads == 0 and "340173" in json.dumps(messages) and "system_notification" in json.dumps(messages)
    else:
        assert reads > 0 and tools[0][0] == "observe"
    assert 0 <= mock.resume_at - result["exitAt"] < 3000
    assert 0 <= answer - result["exitAt"] < 3000
    if mode == "notify":
        assert not cards and not saved
        return
    assert len(cards) == 1
    if mode in ("normal", "lookalike"):
        expected = 0 if mode == "normal" else 3
        assert saved == [("observe", "Await", 0)]
        assert json.loads(observed)["exit_code"] == expected
        assert json.loads(observed)["status"] == "completed"
        assert "complete {" in cards[0]
        if mode == "normal":
            assert "line 10" in terminal.read_text()
    else:
        status = "aborted" if mode.startswith("aborted") or mode == "interrupted" else "failed"
        if mode in ("unknown", "interrupted"):
            text = terminal.read_text()
            assert "status: " + status in text and "exit_code: unknown" in text, text
            print(mode, "terminal", status, "model", observed, flush=True)
        if mode.endswith(("Text", "Past")):
            text = terminal.read_text()
            assert "status: " + status in text and "exit_code: 77" in text
            print(mode, "header", status, "model", observed, flush=True)
        assert saved == [("observe", "Await", 1)]
        assert status in observed and str(terminal) in observed
        assert "error {" in cards[0] and status in cards[0]


if __name__ == "__main__":
    modes = ["lookalike", "error", "aborted", "eof", "unknown", "interrupted", "normal", "notify",
             "eofText", "abortedText", "eofPast", "abortedPast"]
    selected = sys.argv[1:] or modes
    assert set(selected) <= set(modes)
    for endpoint in (CHAT, RESPONSES):
        run_cases({endpoint: selected}, Mock, exercise)
