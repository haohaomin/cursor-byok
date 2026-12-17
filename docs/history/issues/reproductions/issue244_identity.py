"""Check that worker state, visible events and history use the same link IDs."""
from contextlib import closing
import json
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_corrections import ROOT
from issue244_notifications import Mock, values
from issue244_visible_attention import notice


def exercise(port, codec, mock, db, env):
    def send(uid, *items):
        request = ROOT + "action {background_task_completion_action {request_context {} " + "".join(items) + "}}}"
        output = [frame for frame, _ in frames(port, uid, codec, request)]
        users = [frame for frame in output if "user_message_appended {" in frame]
        print(mock.mode, uid, len(users), "turns", len(mock.calls), "model calls", flush=True)
        return users

    def link(item, tool="shared", agent="worker", thread="one"):
        return item.replace('tool_call_id:"shared"', 'tool_call_id:' + json.dumps(tool)).replace(
            'subagent_id:"worker"', 'subagent_id:' + json.dumps(agent) + ' thread_id:' + json.dumps(thread))

    if mock.mode.endswith("late"):
        finished = notice("A", "Finished", 300, done=True, hidden=True)
        assert not send("record", link(finished, " shared ", " worker "))
        mock.restart()
        assert not send("late", link(notice("A", "Expired", 500))) and not mock.calls
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
            assert conn.execute("SELECT COUNT(*) FROM cursor_worker_tasks").fetchone() == (1,)
        return
    event = notice("B", "Review this", 200)
    padded = link(event, " shared ", " worker ", " one ")
    canonical = link(event)
    if mock.mode.endswith("batch"):
        assert len(send("initial", padded, canonical)) == 1
    else:
        assert len(send("initial", padded)) == 1
    assert len(mock.calls) == 1
    mock.restart()
    assert not send("retry", canonical) and len(mock.calls) == 1
    # A distinct thread remains visible even with identical text, task and time.
    [user] = send("other", link(event, thread="two"))
    assert values(user, "thread_id") == [b"two"]
    assert len(mock.calls) == 2
    key = "messages" if mock.endpoint == CHAT else "input"
    first, last = (call[key] for call in mock.calls)
    assert last[:len(first)] == first
    history = json.dumps(last)
    assert history.count("Review this") == 2
    assert history.count("tool_call_id: shared") == history.count("agent_id: worker") == 2
    assert history.count("thread_id: one") == history.count("thread_id: two") == 1


if __name__ == "__main__":
    run_cases({CHAT: ["chat-late", "chat-retry", "chat-batch"],
               RESPONSES: ["responses-late", "responses-retry", "responses-batch"]}, Mock, exercise)
