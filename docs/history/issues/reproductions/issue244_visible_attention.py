"""Check question admission over real Connect streams using only disposable local services."""
from contextlib import closing
import json
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_corrections import ROOT
from issue244_notifications import Mock, values


def notice(task, text, time, *, done=False, hidden=False, tool=True):
    return ('completions {task_id:"' + task + '" kind:2 title:"Review" subagent_id:"worker" '
            + ('tool_call_id:"shared" ' if tool else '')
            + ('record_only:true ' if hidden else '')
            + ('status:1 reason:1 ' if done else 'reason:5 ')
            + f'completed_at_ms:{time} detail:' + json.dumps(text) + '} ')


def exercise(port, codec, mock, db, env):
    def send(uid, *items):
        request = ROOT + ('action {background_task_completion_action {request_context {} '
                          'system_reminder:"Keep only on last visible" ' + "".join(items) + '}}}')
        output = [f for f, _ in frames(port, uid, codec, request)]
        assert sum("turn_ended {" in f for f in output) == 1
        live = [f for f in output if "user_message_appended {" in f]
        assert all("Keep only on last visible" not in f for f in live[:-1])
        if live:
            assert "Keep only on last visible" in live[-1]
        print(mock.mode, uid, "user turns", len(live), "model calls", len(mock.calls), flush=True)
        return [values(f, "task_id")[0].decode() for f in live]

    assert send("done", notice("A", "Finished", 300, done=True, hidden=True)) == []
    mock.restart()
    assert send("late", notice("A", "EXPIRED-1", 500)) == []
    assert send("newer", notice("B", "Question B", 500, hidden=True)) == []
    assert send("older", notice("B", "EXPIRED-2", 100)) == []
    assert not mock.calls
    assert send("current", notice("B", "Question B", 500)) == ["B"]
    mock.restart()
    assert send("retry", notice("B", "Question B", 500)) == []
    assert send("mixed", notice("C", "EXPIRED-3", 200), notice("D", "Question D", 100),
                notice("C", "Finished C", 300, done=True), notice("A", "EXPIRED-4", 550)) == ["D", "C"]
    assert send("without-tool", notice("E", "Completed E", 300, done=True, hidden=True, tool=False)) == []
    mock.restart()
    assert send("late-without-tool", notice("E", "EXPIRED-5", 400, tool=False)) == []
    assert len(mock.calls) == 2
    key = "messages" if mock.endpoint == CHAT else "input"
    first, second = (call[key] for call in mock.calls)
    assert second[:len(first)] == first
    text = json.dumps(second)
    assert all(text.count(label) == 1 for label in ("Question B", "Question D", "Finished C"))
    assert "EXPIRED-" not in text
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        assert conn.execute("SELECT COUNT(*) FROM messages WHERE message_id LIKE 'runtime:background-completed:%'").fetchone() == (3,)
        assert conn.execute("SELECT status FROM runs").fetchall() == [("completed",)] * 2
        tasks = conn.execute("SELECT task_key, finished, latest_question_ms FROM cursor_worker_tasks").fetchall()
        assert len(tasks) == 5
        assert {json.loads(key)[1]: (finished, at) for key, finished, at in tasks} == {
            "A": (1, 550), "B": (0, 500), "C": (1, 200), "D": (0, 100), "E": (1, 400)
        }


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Mock, exercise)
