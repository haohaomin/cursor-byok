"""Exercise SQLite rollback and deferred COMMIT failures on disposable #244 notification stores."""
from contextlib import closing
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_corrections import ROOT
from issue244_notifications import Mock
from issue244_visible_attention import notice


def exercise(port, codec, mock, db, env):
    def send(label, item, expected_error=None):
        request = ROOT + "action {background_task_completion_action {request_context {} " + item + "}}}"
        errors = []
        stream = frames(port, label, codec, request, expected_error, observe_error=errors.append)
        replies = [frame for frame, _ in stream]
        assert len(errors) == int(expected_error is not None)
        assert sum("turn_ended {" in frame for frame in replies) == int(not errors)
        return sum("user_message_appended {" in frame for frame in replies)

    question = notice("A", "Confirm A", 100)
    done = notice("A", "Finished A", 200, done=True)
    assert send("waiting", notice("A", "Confirm A", 100, hidden=True)) == 0
    with closing(sqlite3.connect(db.as_uri() + "?mode=rw", uri=True)) as conn:
        def snapshot():
            return tuple(conn.execute(query).fetchall() for query in (
                "SELECT * FROM cursor_worker_tasks",
                "SELECT * FROM cursor_subagent_runs",
                "SELECT * FROM cursor_checkpoints",
                "SELECT * FROM messages",
                "SELECT * FROM runs",
                "SELECT * FROM probe_deferred",
            ))

        conn.execute("""CREATE TABLE probe_deferred (
            parent TEXT REFERENCES conversations(conversation_id) DEFERRABLE INITIALLY DEFERRED)""")
        initial = snapshot()
        assert [len(rows) for rows in initial] == [1, 1, 1, 0, 0, 0]
        for name, statement, expected in (
            ("rollback", "SELECT RAISE(ROLLBACK, 'test-auto-rollback')", "test-auto-rollback"),
            ("commit", "INSERT INTO probe_deferred VALUES ('absent')", "FOREIGN KEY constraint failed"),
        ):
            conn.execute(f"""CREATE TRIGGER probe_after_card AFTER UPDATE ON cursor_subagent_runs
                             BEGIN {statement}; END""")
            try:
                assert send(name, done, expected) == 0
                assert snapshot() == initial and not mock.calls
            finally:
                conn.execute("DROP TRIGGER probe_after_card")
            print(mock.mode, name, "state unchanged", flush=True)
        assert send("question", question) == 1
        assert send("retry-finish", done) == 1
        assert send("duplicate", done) == 0
        assert send("late", notice("A", "Question after finish", 300)) == 0
        assert len(mock.calls) == 2
        assert conn.execute("SELECT finished FROM cursor_worker_tasks").fetchall() == [(1,)]
        assert conn.execute("SELECT status FROM runs").fetchall() == [("completed",)] * 2
        assert conn.execute("SELECT COUNT(*) FROM messages WHERE role='user'").fetchone() == (2,)
        assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
        print(mock.mode, "recovered without restart, 2 user turns and 2 model calls", flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Mock, exercise)
