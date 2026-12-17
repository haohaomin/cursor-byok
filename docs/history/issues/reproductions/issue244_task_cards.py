"""Pass background Task checkpoints received over Connect to isolated Glass card functions."""
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases
from issue244_corrections import ROOT
from issue244_notifications import values
from issue296_endings import raw


class Provider(ToolModel):
    @property
    def tools(self):
        return [("task-call", "Task", {
            "description": "Check the fixture", "prompt": "Inspect the fixture",
            "subagent_type": "generalPurpose", "run_in_background": not self.server.mode.endswith("-handoff"),
        }), None]


def exercise(port, codec, mock, db, env):
    snapshots = []
    handoff = mock.mode.endswith("-handoff")

    def run(uid, action, expected):
        cache, state, ended = {}, "", 0

        def receive(frame):
            key, data = raw(frame, "blob_id"), raw(frame, "blob_data")
            assert key == sha256(data).digest() and key not in cache
            cache[key] = data

        def decode(kind, key):
            return subprocess.check_output([*codec, "--decode=agent.v1." + kind], input=cache[key]).decode()

        stopping = handoff and uid == "start"
        error = "run was cancelled" if stopping else None
        for frame, append in frames(port, uid, codec, ROOT + 'action {' + action + '}}', error, observe_set=receive):
            if "exec_server_message {" in frame:
                assert uid == "start" and "subagent_args {" in frame
                assert 'tool_call_id: "task-call"' in frame
                if stopping:
                    append('conversation_action {background_subagent_action {tool_call_id:"task-call"}}',
                           'conversation_action {cancel_action {interrupted_pending_tool_call_resolutions {'
                           'resolutions {tool_call_id:"task-call" task_result {success {is_background:true '
                           'background_reason:SUBAGENT_BACKGROUND_REASON_USER_REQUEST}}}}}}')
                    continue
                identifier = re.search(r'\bid: (\d+)', frame)
                exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
                append('exec_client_message {id:' + (identifier[1] if identifier else "0") +
                       ' exec_id:' + exec_id + ' subagent_result {success {agent_id:"worker" '
                       'background_reason:1 transcript_path:"/fixture/worker.jsonl"}}}')
            if "conversation_checkpoint_update {" in frame:
                state = frame
            ended += "turn_ended {" in frame
        if not stopping:
            assert ended == 1
        assert len(mock.calls) == (1 if handoff else 2)
        key, = values(state, "turns")
        turn = decode("ConversationTurnStructure", key)
        decode("UserMessage", raw(turn, "user_message"))
        steps = values(turn, "steps")
        dispatch, = re.findall(r"subagent_dispatch_steps \{([^}]+)\}", turn)
        index = re.search(r"step_index: (\d+)", dispatch)
        index = int(index[1]) if index else 0
        call = raw(dispatch, "tool_call_id").decode()
        assert "SUBAGENT_DISPATCH_TOOL_TASK" in dispatch and "backgrounded: true" in dispatch
        step = decode("ConversationStep", steps[index])
        assert "task_tool_call {" in step and "is_background: true" in step
        assert raw(step, "tool_call_id").decode() == call
        run = state.split("subagent_runs_by_parent_tool_call_id {", 1)[1].split("}", 1)[0]
        assert raw(run, "key").decode() == call
        if stopping:
            assert "subagent_id:" not in run and "agent_id:" not in step
        else:
            assert raw(run, "subagent_id") == b"worker"
        status = re.search(r"status: SUBAGENT_RUN_STATUS_(\w+)", run)[1]
        snapshots.append(dict(uid=uid, expected=expected, status=status, call=call,
                              steps=[key.hex() for key in steps], index=index))
        assert snapshots[0]["steps"] == snapshots[-1]["steps"]

    run("start", 'user_message_action {request_context {} user_message {text:"Check" '
        'message_id:"start" mode:AGENT_MODE_AGENT}}', "running")
    mock.restart()
    for uid, status, reason, stamp, expected in [
        ("waiting", 0, 5, 200, "running"),
        ("done", 1, 1, 300, "success"),
        ("late", 0, 5, 400, "success"),
        ("corrected", 2, 1, 300, "error"),
        ("old", 1, 1, 200, "error"),
        ("aborted", 3, 1, 500, "cancelled"),
    ]:
        if uid == "corrected":
            mock.restart()
        run(uid, 'background_task_completion_action {request_context {} completions {'
            'task_id:"worker" subagent_id:"worker" tool_call_id:"task-call" kind:2 '
            f'status:{status} reason:{reason} completed_at_ms:{stamp} title:"Check" '
            'record_only:true}}', expected)
    print(mock.mode, "model calls", len(mock.calls), "checkpoints", len(snapshots), flush=True)
    subprocess.run(["node", Path(__file__).with_name("issue244_dispatch_steps.mjs"), "--stdin"],
                   input=json.dumps(snapshots), text=True, check=True, timeout=15)


if __name__ == "__main__":
    run_cases({CHAT: ["chat", "chat-handoff"], RESPONSES: ["responses", "responses-handoff"]}, Provider, exercise)
