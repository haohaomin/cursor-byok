"""Recover TodoWrite state when an automatic summary contains no todo data."""
from contextlib import closing
import json
import re
import sqlite3
from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue214_379_todos import arguments
from issue244_notifications import values, decode
from issue504_compaction import Compact


class Provider(Compact):
    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    mode = mock.mode.split("-")[-1]
    base = 'run_request {conversation_id:"todos" requested_model {model_id:"test-model"} '
    start = base + ('action {user_message_action {user_message {text:"Finish tasks" message_id:"start" '
                    'mode:AGENT_MODE_AGENT}}}}')
    create = arguments(1)
    create["todos"][1]["dependencies"] = ["first"]
    edits = [("bad", "TodoWrite", dict(merge=True, todos=[dict(id="missing", status="completed")])),
             ("patch", "TodoWrite", arguments(2)), None]
    mock.tools = [("create", "TodoWrite", create), None, None] + ([None] if mode != "live" else []) + edits
    cards, state = [], ""
    def run(uid, req):
        nonlocal state
        for frame, _ in frames(port, uid, codec, req):
            assert "exec_server_message {" not in frame
            if "update_todos_tool_call {" in frame and "result {" in frame:
                cards.append(re.findall(r"status: TODO_STATUS_(\w+)", frame.split("result {",1)[1]) if "success {" in frame else "error")
            if "conversation_checkpoint_update {" in frame:
                state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
    run("initial", start)
    if mode != "live":
        mock.restart()
        run("patch", base + (state if mode == "wire" else "") + " action {resume_action {}}}")
    mock.restart()
    run("check",base + "action {resume_action {}}}")
    with closing(sqlite3.connect(db.as_uri()+"?mode=ro", uri=True)) as conn:
        rows = conn.execute("SELECT status FROM runs ORDER BY rowid").fetchall()
        todos = [decode(conn,codec,"TodoItem", key) for key in values(state,"todos")]
        results = conn.execute("SELECT call_id,result_is_error FROM tool_round_calls ORDER BY rowid").fetchall()
    history = [json.dumps(c["messages" if mock.endpoint == CHAT else "input"]) for c in mock.calls]
    assert rows == [("completed",)] * (2 if mode == "live" else 3)
    assert cards == [["COMPLETED", "PENDING"], "error", ["COMPLETED","COMPLETED"]]
    assert results == [("create",0), ("bad",1), ("patch",0)]
    assert len(todos) == 2 and "First task" in todos[0] and "Second task" in todos[1]
    assert 'dependencies: "first"' in todos[1]
    assert all("TODO_STATUS_COMPLETED" in t for t in todos)
    assert len(values(state, "summary_archives")) == 1
    assert len(history) == (7 if mode == "live" else 8)
    assert "Second task" in history[2]
    assert all("DIGEST_ONE" in h for h in history[3:])
    print(mock.mode, cards, rows, results, len(todos), len(values(state,"summary_archives")),
          [("DIGEST_ONE" in h,"Second task" in h) for h in history],flush=True)


if __name__ == "__main__":
    modes = ["live","wire","local"]
    run_cases({CHAT: ["chat-" + m for m in modes], RESPONSES: ["responses-" + m for m in modes]}, Provider, exercise)
