"""Reopen compacted goals and delayed background status with an empty Cursor cache."""
from hashlib import sha256
import subprocess

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases
from issue244_notifications import values
from issue296_endings import raw


class Provider(ToolModel):
    tools = [
        ("create", "CreateGoal", {"objective": "Keep the exact goal"}),
        None, None, None,
        ("finish", "UpdateGoal", {"status": "complete"}),
        None,
    ]


FIELDS = ("turns", "root_prompt_messages_json", "summary", "summary_archive", "summary_archives")


def exercise(port, codec, mock, db, env):
    def run(uid, text=None, prior="", owner="root", record=False):
        action = "goal_continuation_action {}"
        if text:
            action = ('user_message_action {request_context {} user_message {text:"' + text +
                      '" message_id:"' + uid + '" mode:AGENT_MODE_AGENT}}')
        if record:
            action = ('background_task_completion_action {request_context {} completions {'
                      'task_id:"worker" subagent_id:"worker" tool_call_id:"task-call" kind:2 '
                      'status:2 reason:1 completed_at_ms:300 title:"Correction" detail:"corrected" '
                      'record_only:true}}')
        request = ('run_request {conversation_id:"goals" agent_session_id:"' + owner +
                   '" requested_model {model_id:"test-model"} action {' + action + '} ' + prior + '}')
        known = {key for field in FIELDS for key in values(prior, field)}
        cache, state, ended = {}, "", 0

        def receive(frame):
            key, data = raw(frame, "blob_id"), raw(frame, "blob_data")
            assert sha256(data).digest() == key and key not in cache
            cache[key] = data

        def decode(kind, key):
            return subprocess.check_output([*codec, "--decode=agent.v1." + kind], input=cache[key]).decode()

        for frame, _ in frames(port, uid, codec, request, observe_set=receive):
            assert "exec_server_message {" not in frame, frame[:300]
            ended += "turn_ended {" in frame
            if "conversation_checkpoint_update {" not in frame:
                continue
            state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
            if owner != "root":
                continue
            for field in FIELDS:
                for key in values(state, field):
                    assert key in known or key in cache, (uid, field)
            if prior:
                continue
            for key in values(state, "turns"):
                turn = decode("ConversationTurnStructure", key)
                decode("UserMessage", raw(turn, "user_message"))
                for step in values(turn, "steps"):
                    decode("ConversationStep", step)
            for key in values(state, "summary_archives"):
                archive = decode("ConversationSummaryArchive", key)
                for child in values(archive, "summarized_messages") + values(archive, "summary_message"):
                    assert child in cache and list(cache).index(child) < list(cache).index(key)
        assert state and ended == 1, (uid, ended)
        if owner != "root":
            assert not cache
        print(mock.mode, uid, "sets", len(cache), "model calls", len(mock.calls), flush=True)
        return state

    seed = run("create", "Create goal")
    assert "GOAL_STATUS_ACTIVE" in seed
    goal = raw(seed, "goal_id")
    compact = run("compact", "/summarize", seed)
    assert "self_summary_count: 1" in compact and values(compact, "summary_archives")
    mock.restart()
    run("foreign", owner="other")
    assert len(mock.calls) == 3
    resumed = run("resume")
    assert "continuation_count: 1" in resumed and "GOAL_STATUS_ACTIVE" in resumed
    mock.restart()
    completed = run("finish")
    assert "GOAL_STATUS_COMPLETE" in completed and "continuation_count: 2" in completed
    assert len(mock.calls) == 6
    mock.restart()
    late = run("late", prior=seed)
    status = run("record", record=True)
    duplicate = run("duplicate", record=True)
    assert len(mock.calls) == 6
    for state in (compact, resumed, completed, late, status, duplicate):
        assert raw(state, "goal_id") == goal and 'objective: "Keep the exact goal"' in state
        assert values(state, "summary_archives") == values(compact, "summary_archives")
    for state in (late, status, duplicate):
        assert values(state, "turns") == values(completed, "turns")
        assert "GOAL_STATUS_COMPLETE" in state
    for state in (status, duplicate):
        assert "SUBAGENT_RUN_STATUS_ERROR" in state and 'detail: "corrected"' in state


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Provider, exercise)
