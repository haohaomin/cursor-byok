"""Join a local Task fork and follow-up with an isolated Glass spawn on two Connect streams."""
from contextlib import closing
import json
from pathlib import Path
import re
import sqlite3
import subprocess

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases
from issue244_notifications import values

MODEL = 'requested_model {model_id:"test-model" parameters {id:"reasoning" value:"high"}} '
PARENT = 'run_request {conversation_id:"parent" ' + MODEL
PROMPT = "Inspect the fork"
NEXT = "Continue child review"


class Mock(ToolModel):
    def do_POST(self):
        branch = dict(description="Review", prompt=PROMPT, subagent_type="explore",
                      model="ignored-model", resume=" Self ", run_in_background=self.server.mode.startswith("bg-"))
        follow = dict(description="Review", prompt=NEXT, resume="child")
        cloud = dict(branch, environment="cloud")
        self.tools = [None, ("branch", "Task", branch), None, None,
                      ("again", "Task", follow), None, None, ("cloud", "Task", cloud), None]
        super().do_POST()

    def log_message(self, *_):
        pass


def action(uid, prompt):
    return ('action {user_message_action {user_message {text:' + json.dumps(prompt) +
            ' message_id:' + json.dumps(uid) + ' mode:AGENT_MODE_AGENT}}}}')


def spawn(frame, state):
    def one(key):
        value, = values(frame, key)
        return value.decode()

    assert "resume_agent_id:" not in frame and "subagent_args {" in frame
    assert 'id: "reasoning"' in frame and 'value: "high"' in frame
    task = dict(toolCallId=one("tool_call_id"), prompt=one("prompt"), modelId=one("model_id"),
                forkAgentId=one("fork_agent_id"), parentConversationId=one("parent_conversation_id"),
                rootParentConversationId=one("root_parent_conversation_id"), subagentType=one("subagent_type"),
                runInBackground="run_in_background: true" in frame,
                modelParameters=[dict(id="reasoning", value=one("value"))])
    assert task["toolCallId"] == "branch" and task["subagentType"] == "explore"
    result = subprocess.check_output(["node", Path(__file__).with_suffix(".mjs")],
                                     input=json.dumps(dict(state=state, task=task, resume=" Self ")),
                                     text=True, timeout=10)
    return json.loads(result)


def exercise(port, codec, mock, db, env):
    child_state = ""
    parent_state = ""
    executions = []
    deferred = mock.mode.startswith("bg-")

    def run_child(uid, call, prompt):
        nonlocal child_state
        request = ('run_request {conversation_id:"child" subagent_type_name:"explore" '
                   'suppress_subagent_progress_update_tool:true ' + MODEL +
                   child_state + action("child-" + uid, prompt))
        headers = {"x-parent-request-id": uid, "x-parent-agent-tool-call-id": call}
        ended = 0
        for reply, _ in frames(port, "child-" + uid, codec, request, parent_headers=headers):
            assert "exec_server_message {" not in reply
            if "conversation_checkpoint_update {" in reply:
                child_state = reply.replace("conversation_checkpoint_update", "conversation_state", 1)
            ended += "turn_ended {" in reply
        assert ended == 1

    for uid, text in [("seed", "History marker 217"), ("delegate", "Branch the conversation"),
                      ("follow", "Follow up"), ("reject", "Unsupported case")]:
        if uid in ("follow", "reject"):
            mock.restart()
        turns = 0
        for frame, append in frames(port, uid, codec, PARENT + action(uid, text)):
            if "conversation_checkpoint_update {" in frame:
                parent_state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
            if "exec_server_message {" in frame:
                assert uid in ("delegate", "follow") and "subagent_args {" in frame
                call = "branch" if uid == "delegate" else "again"
                executions.append(call)
                if uid == "delegate":
                    assert parent_state
                    child = spawn(frame, parent_state)
                    child_state, prompt = child["state"], child["prompt"]
                    assert child["id"] == "child" and prompt == PROMPT
                else:
                    assert 'resume_agent_id: "child"' in frame and "fork_agent_id:" not in frame
                    assert 'prompt: "' + NEXT + '"' in frame and "model_parameters {" not in frame
                    prompt = NEXT
                background = uid == "delegate" and deferred
                if not background:
                    run_child(uid, call, prompt)
                else:
                    assert "run_in_background: true" in frame
                result = 'background_reason:1' if background else 'final_message:"Done"'
                number = re.search(r"\bid: (\d+)", frame)
                exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
                append("exec_client_message {id:" + (number[1] if number else "0") +
                       " exec_id:" + exec_id + ' subagent_result {success {agent_id:"child" ' + result + "}}}")
            turns += "turn_ended {" in frame
        assert turns == 1
        if deferred and uid == "delegate":
            assert 'subagent_id: "child"' in parent_state and "SUBAGENT_RUN_STATUS_BACKGROUNDED" in parent_state
            run_child(uid, "branch", PROMPT)
            request = PARENT + ('action {background_task_completion_action {request_context {} completions {'
                                'task_id:"child" subagent_id:"child" tool_call_id:"branch" kind:2 '
                                'status:1 reason:1 completed_at_ms:300 title:"Review" record_only:true}}}}')
            replies = [f for f, _ in frames(port, "record", codec, request)]
            assert len(mock.calls) == 4 and sum("turn_ended {" in r for r in replies) == 1
            update, = [r for r in replies if "conversation_checkpoint_update {" in r]
            assert 'subagent_id: "child"' in update and "SUBAGENT_RUN_STATUS_SUCCESS" in update
        if deferred and uid == "follow":
            assert "SUBAGENT_RUN_STATUS_SUCCESS" in parent_state
    assert executions == ["branch", "again"] and len(mock.calls) == 9
    key = "messages" if mock.endpoint == CHAT else "input"
    history = [r[key] for r in mock.calls]
    if deferred:
        # The parent acknowledges the background launch before the child starts.
        history[2], history[3] = history[3], history[2]
    for i in [2, 5]:
        assert json.dumps(history[i]).count("History marker 217") == 1
        assert json.dumps(history[i]).count("Branch the conversation") == 1, [
            (m.get("role"), m.get("type"), "Branch the conversation" in json.dumps(m)) for m in history[i]]
        assert json.dumps(history[i]).count(PROMPT) == 1
        assert "ignored-model" not in json.dumps(history[i])
        request = mock.calls[3 if i == 2 and deferred else i]
        assert request["model"] == "test-model"
        assert "UpdateCurrentStep" not in json.dumps(request["tools"])
    assert history[5][:len(history[2])] == history[2]
    assert json.dumps(history[5]).count(NEXT) == 1
    for i, j in [(0, 1), (1, 3), (3, 4), (4, 6), (6, 7), (7, 8)]:
        assert history[j][:len(history[i])] == history[i]
    assert json.dumps(history[8]).count("Subagent ID: child") == 1
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        assert conn.execute("SELECT conversation_id,count(*) FROM runs WHERE status='completed' "
                            "GROUP BY conversation_id ORDER BY 1").fetchall() == [("child", 2), ("parent", 4)]
        rows = dict(conn.execute("SELECT call_id,result_is_error FROM tool_round_calls"))
        assert rows == {"branch": 0, "again": 0, "cloud": 1}, rows
    print(mock.mode, "two restarts, 6 runs, 9 requests, fork, resume, cloud rejection passed", flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["bg-chat", "fork-chat"], RESPONSES: ["bg-responses", "fork-responses"]}, Mock, exercise)
