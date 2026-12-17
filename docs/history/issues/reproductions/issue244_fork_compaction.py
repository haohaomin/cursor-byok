"""Replay a staged parent Task after compaction and verify the fork still resumes."""
from contextlib import closing
import json
import re
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_fork import MODEL, NEXT, PARENT, PROMPT, action, spawn
from issue244_notifications import values
from issue296_recovery import Model


class CompactTask(Model):
    def reply_frames(self, reply):
        step = len(self.server.calls)
        overflow = 4 if self.server.mode.endswith("-fg") else 3
        if step == overflow:
            yield {"type": "error", "code": "context_length_exceeded", "message": "input refused"}
            return
        if step == overflow + 1:
            if self.path == CHAT:
                reply["choices"][0]["delta"]["content"] = "FORK_DIGEST"
            else:
                reply["response"]["output"][0]["content"][0]["text"] = "FORK_DIGEST"
        yield reply

    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    bg = not mock.mode.endswith("-fg")
    branch = dict(description="Review", prompt=PROMPT, subagent_type="explore",
                  model="ignored-model", resume=" Self ", run_in_background=bg)
    follow = dict(description="Review", prompt=NEXT, resume="child")
    mock.tools = [None, ("branch", "Task", branch)] + [None] * 5 + [("again", "Task", follow)] + [None] * 5
    child_state = pending = ""
    executions = []

    def child(uid, call, prompt):
        nonlocal child_state
        request = ('run_request {conversation_id:"child" subagent_type_name:"explore" '
                   'suppress_subagent_progress_update_tool:true ' + MODEL +
                   child_state + action("child-" + uid, prompt))
        headers = {"x-parent-request-id": uid, "x-parent-agent-tool-call-id": call}
        ended = 0
        for frame, _ in frames(port, "child-" + uid, codec, request, parent_headers=headers):
            assert "exec_server_message {" not in frame
            if "conversation_checkpoint_update {" in frame:
                child_state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
            ended += "turn_ended {" in frame
        assert ended == 1

    def parent(uid, body):
        nonlocal pending, child_state
        ended = 0
        state = ""
        for frame, append in frames(port, uid, codec, PARENT + body):
            if "conversation_checkpoint_update {" in frame:
                state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
                if uid == "delegate" and "pending_tool_calls:" in state and not pending:
                    pending = state
            if "exec_server_message {" in frame:
                assert uid in ("delegate", "follow"), (uid, frame[:220])
                call = "branch" if uid == "delegate" else "again"
                executions.append(call)
                if uid == "delegate":
                    fork = spawn(frame, state)
                    child_state = fork["state"]
                    assert fork["id"] == "child" and fork["prompt"] == PROMPT
                else:
                    assert 'resume_agent_id: "child"' in frame and "fork_agent_id:" not in frame
                deferred = bg and uid == "delegate"
                if not deferred:
                    child(uid, call, PROMPT if uid == "delegate" else NEXT)
                result = 'background_reason:1' if deferred else 'final_message:"Done"'
                number = re.search(r"\bid: (\d+)", frame)
                exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
                append("exec_client_message {id:" + (number[1] if number else "0") +
                       " exec_id:" + exec_id + ' subagent_result {success {agent_id:"child" ' + result + "}}}")
            ended += "turn_ended {" in frame
        print(mock.mode, uid, len(mock.calls), len(values(state, "summary_archives")),
              re.findall(r"SUBAGENT_RUN_STATUS_\w+", state), flush=True)
        assert ended == 1 and state and "pending_tool_calls:" not in state
        if bg and uid != "seed":
            waiting = uid == "delegate" or (uid == "retry" and mock.mode.endswith("-after"))
            expected = "BACKGROUNDED" if waiting else "SUCCESS"
            assert values(state, "subagent_id") == [b"child"]
            assert re.findall(r"SUBAGENT_RUN_STATUS_(\w+)", state) == [expected]
        return state

    parent("seed", action("seed", "History marker 217"))
    initial = parent("delegate", action("delegate", "Branch the conversation"))
    assert pending and len(values(initial, "summary_archives")) == 1
    record = ('action {background_task_completion_action {request_context {} completions {'
              'task_id:"child" subagent_id:"child" tool_call_id:"branch" kind:2 '
              'status:1 reason:1 completed_at_ms:300 title:"Review" record_only:true}}}}')
    if bg:
        child("delegate", "branch", PROMPT)
        if mock.mode.endswith("-before"):
            parent("record", record)
    assert len(mock.calls) == 6
    mock.restart()
    recovered = parent("retry", pending + "action {resume_action {}}}")
    if mock.mode.endswith("-after"):
        parent("record", record)
    mock.restart()
    final = parent("follow", action("follow", "Follow up"))
    assert executions == ["branch", "again"] and len(mock.calls) == 10
    key = "messages" if mock.endpoint == CHAT else "input"
    history = [json.dumps(r[key]) for r in mock.calls]
    for i in (5 if bg else 2, 8):
        assert history[i].count("History marker 217") == history[i].count(PROMPT) == 1
        assert "FORK_DIGEST" not in history[i]
    assert history[8].count(NEXT) == 1
    for i in (6, 7, 9):
        assert history[i].count("FORK_DIGEST") == 1
    for state in (recovered, final):
        assert values(state, "summary_archives") == values(initial, "summary_archives")
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        assert conn.execute("SELECT call_id,result_is_error FROM tool_round_calls ORDER BY rowid").fetchall() == [
            ("branch", 0), ("again", 0)]


if __name__ == "__main__":
    modes = ["fg", "before", "after"]
    run_cases({CHAT: ["chat-" + mode for mode in modes],
               RESPONSES: ["responses-" + mode for mode in modes]}, CompactTask, exercise)
