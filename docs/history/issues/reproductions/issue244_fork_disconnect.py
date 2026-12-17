"""Lose the connection or process after a child starts, before Task result delivery."""
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from contextlib import closing
import json
import sqlite3
from time import monotonic, sleep

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases
from issue244_fork import PARENT, MODEL, PROMPT, action, spawn


class Provider(ToolModel):
    tools = [("branch", "Task", dict(description="Review", prompt=PROMPT, subagent_type="explore",
                                     resume=" Self ", run_in_background=False)), None, None, None]

    def do_POST(self):
        if len(self.server.calls) == 1 and self.server.mode.endswith("-running"):
            self.server.entered.set()
            assert self.server.release.wait(15)
        super().do_POST()

    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    def rows():
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
            return conn.execute("""SELECT r.conversation_id,r.status,r.run_kind,r.parent_tool_call_id,
                c.status,c.result_content,c.result_is_error,r.run_id,r.parent_run_id,
                (SELECT COUNT(*) FROM cursor_tool_completions)
                FROM runs r LEFT JOIN tool_rounds t USING(run_id)
                LEFT JOIN tool_round_calls c USING(round_id) ORDER BY r.rowid""").fetchall()

    request = PARENT + action("delegate", "Fork this review")
    staged, state, task = "", "", None
    running = mock.mode.endswith("-running")
    late = "-late" in mock.mode
    abort_claim = mock.mode.endswith("-late-rollback")
    abort_model = mock.mode.endswith("-late-retry")
    restart_pending = mock.mode.endswith("-restart")
    mock.entered, mock.release = Event(), Event()

    def check_disconnect():
        until = monotonic() + 5
        while rows()[0][1] == "running" and monotonic() < until:
            sleep(.05)
        parent, child = rows()
        assert parent[:5] == ("parent", "cancelled", "root", None, "completed"), parent
        assert parent[6] == 1 and parent[9] == 0 and parent[5].count("Subagent ID: child") == 1
        assert child[:4] == ("child", "running" if running else "completed", "subagent", "branch"), child
        assert child[8] == parent[7]
        print(mock.mode, "before releasing child" if running else "after child finished", parent[:7], flush=True)

    with ThreadPoolExecutor(max_workers=1) as executor, closing(frames(port, "delegate", codec, request)) as stream:
        for frame, _ in stream:
            if "conversation_checkpoint_update {" in frame:
                state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
                if "pending_tool_calls:" in state:
                    staged = state
            if "exec_server_message {" in frame:
                task = spawn(frame, state)
            if staged and task:
                break
        assert staged and task
        child_request = ('run_request {conversation_id:"child" subagent_type_name:"explore" '
                         'suppress_subagent_progress_update_tool:true ' + MODEL + task["state"] +
                         action("child-input", task["prompt"]))
        headers = {"x-parent-request-id": "delegate", "x-parent-agent-tool-call-id": "branch"}
        def run_child():
            replies = [f for f, _ in frames(port, "child-run", codec, child_request, parent_headers=headers)]
            assert sum("turn_ended {" in f for f in replies) == 1 and len(mock.calls) == 2
            assert rows()[1][1] == "completed"

        if late:
            stream.close()
            until = monotonic() + 5
            while rows()[0][1] == "running" and monotonic() < until:
                sleep(.05)
            assert rows()[0][:5] == ("parent", "cancelled", "root", None, "unfinished")
            mock.restart()
        future = executor.submit(run_child)
        try:
            if running:
                assert mock.entered.wait(10)
            else:
                future.result(10)
            if restart_pending:
                mock.restart(abrupt=True)
                parent, child = rows()
                assert parent[:5] == ("parent", "running", "root", None, "pending"), parent
                assert child[:5] == ("child", "completed", "subagent", "branch", None), child
                assert child[8] == parent[7]
                print(mock.mode, "after restarting with pending Task", parent[:7], flush=True)
            stream.close()
            if late:
                print(mock.mode, "child after parent disconnect", [r[:5] for r in rows()], flush=True)
            elif not restart_pending:
                check_disconnect()
        finally:
            mock.release.set()
        future.result(10)
    if not restart_pending:
        mock.restart()
    resumed = PARENT + staged + 'action {resume_action {}}}'
    second_failure = mock.mode.endswith("-takeover-restart")
    if abort_claim or abort_model:
        event = ("UPDATE OF status ON tool_round_calls" if abort_claim
                 else "UPDATE OF provider_call_index ON runs")
        with closing(sqlite3.connect(db.as_uri() + "?mode=rw", uri=True)) as conn, conn:
            conn.execute(f"CREATE TRIGGER late_stop BEFORE {event} "
                         "BEGIN SELECT RAISE(ABORT,'late-write-stop'); END")
        output = [f for f, _ in frames(port, "fault", codec, resumed, expected_error="late-write-stop")]
        assert not any("exec_server_message {" in f for f in output)
        assert len(mock.calls) == 2
        with closing(sqlite3.connect(db.as_uri() + "?mode=rw", uri=True)) as conn, conn:
            conn.execute("DROP TRIGGER late_stop")
        before = rows()
        assert before[0][4] == "unfinished"
        if abort_claim:
            assert len(before) == 2, before
        else:
            assert len(before) == 3 and before[2][1] == "failed" and before[2][4] == "completed"
        print(mock.mode, "fault before any Exec or model request", [r[:5] for r in before], flush=True)
        mock.restart(abrupt=True)
    if second_failure:
        # Fail the first durable operation after the ownership transfer, whether
        # that is another tool batch or a continuation without any tools.
        with closing(sqlite3.connect(db.as_uri() + "?mode=rw", uri=True)) as conn, conn:
            for name, event in [("batch", "INSERT ON tool_rounds"),
                                ("model", "UPDATE OF provider_call_index ON runs")]:
                conn.execute(f"CREATE TRIGGER fail_{name} BEFORE {event} "
                             "BEGIN SELECT RAISE(ABORT,'recovery-write-stop'); END")
        output = [f for f, _ in frames(port, "takeover", codec, resumed, expected_error="recovery-write-stop")]
        assert not any("exec_server_message {" in f for f in output)
        assert len(mock.calls) == 2
        with closing(sqlite3.connect(db.as_uri() + "?mode=rw", uri=True)) as conn, conn:
            for name in ["batch", "model"]:
                conn.execute(f"DROP TRIGGER fail_{name}")
        print(mock.mode, "takeover failed before any client or model action", [r[:5] for r in rows()], flush=True)
        assert rows()[2][:2] == ("parent", "failed")
        mock.restart(abrupt=True)
    for n in range(2):
        turns = 0
        for frame, _ in frames(port, f"again-{n}", codec, resumed):
            if "exec_server_message {" in frame:
                raise AssertionError("duplicate fork" if 'fork_agent_id: "parent"' in frame else frame[:200])
            turns += "turn_ended {" in frame
        assert turns == 1 and len(mock.calls) == 3 + n
        key = "messages" if mock.endpoint == CHAT else "input"
        history = json.dumps(mock.calls[-1][key])
        assert history.count("Subagent ID: child") == 1, history[-500:]
        if not restart_pending and not late:
            assert history.count(rows()[0][5].splitlines()[0]) == 1
        if n == 0 and restart_pending:
            mock.restart()
    saved = rows()
    expected = [("parent", "cancelled"), ("child", "completed")]
    if second_failure or abort_model:
        expected.append(("parent", "failed"))
    assert [(r[0], r[1]) for r in saved] == expected + [("parent", "completed")] * 2
    if late:
        assert saved[1][2:4] == ("subagent", "branch") and saved[1][8] == saved[0][7]
        assert saved[0][4] == "unfinished" and saved[2][4] == "completed"
    assert saved[0][9] == 0
    delivered = [r for r in saved if r[4] == "completed"]
    assert len(delivered) == 1 and delivered[0][6] == 1
    assert delivered[0][5].count("Subagent ID: child") == 1
    print(mock.mode, "two resumes without another fork", flush=True)


if __name__ == "__main__":
    suffixes = ["", "-running", "-restart", "-takeover-restart", "-late", "-late-rollback", "-late-retry"]
    run_cases({CHAT: ["chat" + suffix for suffix in suffixes],
               RESPONSES: ["responses" + suffix for suffix in suffixes]}, Provider, exercise)
