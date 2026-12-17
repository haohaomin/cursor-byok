"""Observe a simulated client through actual Connect, tool cards, SQLite and two model APIs."""
from concurrent.futures import ThreadPoolExecutor
import json
import re
import time

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases, tool_history

CASES = ["observer_throw", "transcript_throw", "partial", "silent_read", "silent_observer"]


class Mock(ToolModel):
    tools = [(name, "Await", {"task_id": "child", "block_until_ms": 0}) for name in CASES]


def notify(port, codec):
    request = ('run_request {conversation_id:"await" run_id:"notice" requested_model {model_id:"test-model"} '
               'action {background_task_completion_action {request_context {} completions {'
               'task_id:"child" kind:BACKGROUND_TASK_KIND_SUBAGENT status:BACKGROUND_TASK_STATUS_SUCCESS '
               'title:"Child result" detail:"notification-marker" subagent_id:"child" tool_call_id:"task-call" '
               'reason:BACKGROUND_TASK_COMPLETION_REASON_TASK_FINISHED}}}}')
    for frame, append in frames(port, "notice", codec, request):
        if "exec_server_message {" in frame:
            assert "request_context_args {" in frame
            uid = re.search(r"\bid: (\d+)", frame)
            append("exec_client_message {id:" + (uid[1] if uid else "0") +
                   " request_context_result {success {request_context {}}}}")


def exercise(port, codec, mock, db, env):
    with ThreadPoolExecutor(max_workers=1) as pool:
        observe(port, codec, mock, db, pool)


def observe(port, codec, mock, db, pool):
    notice, messages = None, 0
    request = ('run_request {conversation_id:"await" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Observe existing work" '
               'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    cards, turns, waits = [], 0, []
    waiting_since = None
    reads = []
    for frame, append in frames(port, mock.mode, codec, request):
        if "exec_server_message {" in frame:
            case = CASES[len(cards)]
            uid = re.search(r"\bid: (\d+)", frame)
            uid = uid[1] if uid else "0"
            exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            read = "read_args {" in frame
            if read:
                assert 'path: "/client/child.jsonl"' in frame
                reads.append(case)
            else:
                assert "subagent_await_args {" in frame and 'agent_id: "child"' in frame
            if case == "silent_observer" or (read and case == "silent_read"):
                waiting_since = time.monotonic()
                if read:
                    # A separate connection reports completion while the optional read is silent.
                    notice = pool.submit(notify, port, codec)
                continue
            if case == "observer_throw" or (read and case == "transcript_throw"):
                append("exec_client_control_message {throw {id:" + uid + ' error:"observer failed"}}')
                continue
            if read:
                result = 'read_result {success {file_size:123456 truncated:true content:"partial"}}'
            else:
                status = "still_running" if case == "partial" else "complete"
                result = ('subagent_await_result {' + status +
                          ' {agent_id:"client-alias" transcript_path:"/client/child.jsonl"}}')
            append("exec_client_message {id:" + uid + " exec_id:" + exec_id + " " + result + "}")
        if "await_tool_call {" in frame and "result {" in frame:
            case = CASES[len(cards)]
            assert case in frame
            cards.append(frame)
            if waiting_since is not None:
                elapsed = time.monotonic() - waiting_since
                waits.append(elapsed)
                waiting_since = None
                assert 29 <= elapsed < 40, elapsed
            print(mock.mode, case, "cards", len(cards), "timeouts", waits, flush=True)
        if "user_message_appended {" in frame and "notification-marker" in frame:
            messages += 1
        turns += int("turn_ended {" in frame)
    notice.result(timeout=10)
    print(mock.mode, "notices", messages, "model calls", len(mock.calls), "turns", turns, flush=True)
    assert messages == 1
    history = "messages" if mock.endpoint == CHAT else "input"
    assert "notification-marker" not in json.dumps(mock.calls[3][history])
    assert json.dumps(mock.calls[4][history]).count("notification-marker") == 1
    assert len(cards) == len(CASES) and turns == 1 and len(waits) == 2
    assert reads == CASES[1:-1] and len(mock.calls) == len(CASES) + 1
    seen, saved = tool_history(mock, db)
    assert [uid for uid, _ in seen] == CASES
    assert [r[2] for r in saved] == [1, 0, 0, 0, 1]
    for i, (case, text) in enumerate(seen):
        if case in ("observer_throw", "silent_observer"):
            reason = "observer failed" if case == "observer_throw" else "timed out"
            assert reason in text and reason in cards[i]
        else:
            data = json.loads(text)
            assert data["task_id"] == "child" and data["output_file_path"] == "/client/child.jsonl"
            assert data["status"] == ("still_running" if case == "partial" else "completed")
            assert data["output_length"] == (123456 if case == "partial" else 0)
            assert ("still_running {" if case == "partial" else "complete {") in cards[i]
    print(mock.mode, "model and SQLite agree", len(saved), flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Mock, exercise)
