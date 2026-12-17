"""Check that an invalid todo edit is recoverable and does not corrupt future calls."""
from contextlib import closing
import re
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases, tool_history
from issue214_379_todos import arguments
from issue244_notifications import values, decode
from issue296_recovery import Model

EDITS = {
    "unknown": dict(merge=True, todos=[dict(id="absent", status="completed")]),
    "status": dict(merge=True, todos=[dict(id="second",status="done")]),
    "missing": dict(merge=False, todos=[dict(id="second",status="in_progress")]),
    "empty": {},
    "merge": dict(merge="yes", todos=[dict(id="second",status="completed")]),
    "repeated": dict(merge=False, todos=[dict(id="a",status="pending",content=x) for x in ("one","two")]),
    "mixed": dict(merge=True, todos=[dict(id="second", status="completed"), dict(id="first",content=None)]),
    "dependencies": dict(merge=True, todos=[dict(id="second",dependencies=[9])]),
    "valid": dict(merge=True, todos=[dict(id="second", status="in_progress")]),
}


class Provider(Model):
    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    mode = mock.mode.split("-")[-1]
    mock.tools = [("create", "TodoWrite", arguments(1)), ("patch", "TodoWrite", EDITS[mode]),
                  ("finish", "TodoWrite", arguments(2)), None, None]
    request = ('run_request {conversation_id:"todos" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Finish tasks" message_id:"start" '
               'mode:AGENT_MODE_AGENT}}}}')
    cards, state = [], ""
    for frame, append in frames(port, "initial", codec, request):
        if "update_todos_tool_call {" in frame and "result {" in frame:
            cards.append(re.findall(r"status: TODO_STATUS_(\w+)", frame.split("result {",1)[1]) if "success {" in frame else "error")
        if "conversation_checkpoint_update {" in frame:
            state = frame
    assert len(mock.calls) == 4
    valid = mode == "valid"
    expected = ["COMPLETED","PENDING"]
    assert cards == [expected, ["COMPLETED","IN_PROGRESS"] if valid else "error", ["COMPLETED","COMPLETED"]], cards
    seen, saved = tool_history(mock, db)
    assert [r[2] for r in saved] == [0, int(not valid), 0]
    if not valid:
        assert "TodoWrite" in seen[1][1]
    mock.restart()
    reopened = False
    resume = ('run_request {conversation_id:"todos" requested_model {model_id:"test-model"} '
              'action {resume_action {}}}')
    for frame, _ in frames(port, "reopen", codec, resume):
        if "conversation_checkpoint_update {" in frame:
            reopened = True
            assert values(frame, "todos") == values(state, "todos")
    assert reopened and len(mock.calls) == 5
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        rows = conn.execute("SELECT status FROM runs ORDER BY rowid").fetchall()
        history = conn.execute("SELECT call_id, result_is_error FROM tool_round_calls ORDER BY rowid").fetchall()
        todos = [decode(conn, codec, "TodoItem", key) for key in values(state, "todos")]
    assert rows == [("completed",)]*2
    assert history == [("create",0),("patch",int(not valid)),("finish",0)]
    assert len(todos) == 2 and all("TODO_STATUS_COMPLETED" in t for t in todos)
    assert "First task" in todos[0] and "Second task" in todos[1]
    print(mock.mode, len(mock.calls), cards, rows, history, len(todos), flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat-" + m for m in EDITS], RESPONSES: ["responses-" + m for m in EDITS]}, Provider, exercise)
