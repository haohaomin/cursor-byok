"""Two independent background Tasks with the same provider call ID."""
from contextlib import closing
import re
import sqlite3
import subprocess

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_fork import PARENT, action
from issue244_notifications import values
from issue296_recovery import Model


def exercise(port, codec, mock, db, env):
    mock.tools = []
    for agent in ("first", "second"):
        mock.tools.extend([("common", "Task", dict(description=agent, prompt="Inspect " + agent,
                          subagent_type="explore", run_in_background=True)), None])
    mock.tools.extend([None] * 6)
    calls = []

    def send(uid, body):
        state, ended, users = "", 0, 0
        for frame, append in frames(port, uid, codec, PARENT + body):
            if "conversation_checkpoint_update {" in frame:
                state = frame
            if "exec_server_message {" in frame:
                assert uid in ("first", "second") and "subagent_args {" in frame
                calls.append(values(frame, "tool_call_id")[0].decode())
                number = re.search(r"\bid: (\d+)", frame)
                identity = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
                append("exec_client_message {id:" + (number[1] if number else "0") +
                       " exec_id:" + identity + ' subagent_result {success {agent_id:"' + uid +
                       '" background_reason:1}}}')
            users += "user_message_appended {" in frame
            ended += "turn_ended {" in frame
        assert ended == 1
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
            data = conn.execute("SELECT state FROM cursor_subagent_runs WHERE conversation_id='parent'").fetchall()
        saved = [subprocess.check_output([*codec, "--decode=agent.v1.SubagentRunState"], input=row[0]).decode()
                 for row in data]
        def status(text):
            return (values(text, "subagent_id"), re.findall("SUBAGENT_RUN_STATUS_([A-Z]+)", text))
        expected_agent = b"first" if uid in ("first", "early") else b"second"
        finished = uid in ("early", "finish", "check")
        expected = ([expected_agent], ["SUCCESS" if finished else "BACKGROUNDED"])
        print(mock.mode, uid, status(state), [status(s) for s in saved], flush=True)
        assert status(state) == expected
        assert [status(s) for s in saved] == [expected]
        if uid == "late":
            assert users == int(mock.mode.endswith("-visible"))

    def record(agent, stamp, result):
        return ('action {background_task_completion_action {request_context {} completions {task_id:"' +
                agent + '" subagent_id:"' + agent + '" tool_call_id:"common" kind:2 status:' + str(result) +
                ' reason:1 completed_at_ms:' + str(stamp) + ' title:"' + agent + '" record_only:true}}}}')

    send("first", action("first", "one"))
    if mock.mode.endswith("-early"):
        send("early", record("first", 100, 1))
    mock.restart()
    send("second", action("second", "two"))
    late = record("first", 300, 2)
    if mock.mode.endswith("-visible"):
        late = late.replace("record_only:true", "record_only:false")
    send("late", late)
    send("finish", record("second", 200, 1))
    mock.restart()
    send("check", action("check", "report"))
    assert len(mock.calls) == 5 + int(mock.mode.endswith("-visible"))
    assert calls == ["common", "common"]


if __name__ == "__main__":
    run_cases({CHAT: ["chat-early", "chat-late", "chat-visible"],
               RESPONSES: ["responses-early", "responses-late", "responses-visible"]}, Model, exercise)
