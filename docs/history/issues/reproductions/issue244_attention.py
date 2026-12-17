"""Status-only worker questions cannot change a terminal result or mask corrections."""
from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_corrections import ROOT, read_run
from issue244_notifications import Mock

STATE = ('conversation_state {mode:AGENT_MODE_AGENT subagent_runs_by_parent_tool_call_id {'
         'key:"task-call" value {parent_tool_call_id:"task-call" subagent_id:"worker" '
         'status:SUBAGENT_RUN_STATUS_BACKGROUNDED}}} ')


def exercise(port, codec, mock, db, env):
    def record(uid, reason, status, timestamp):
        request = ROOT + STATE + ('action {background_task_completion_action {request_context {} completions {'
                                  'task_id:"worker" subagent_id:"worker" tool_call_id:"task-call" kind:2 '
                                  f'status:{status} reason:{reason} completed_at_ms:{timestamp} '
                                  f'title:"Worker" detail:"{uid}" record_only:true' + '}}}}')
        output = [f for f, _ in frames(port, uid, codec, request)]
        assert sum("turn_ended {" in f for f in output) == 1 and not mock.calls
        state, = [f for f in output if "conversation_checkpoint_update {" in f]
        saved = read_run(db, codec)
        assert all(line.strip() in state for line in saved.splitlines())
        return saved

    waiting = record("new-question", 5, 0, 400)
    assert "SUBAGENT_RUN_STATUS_BACKGROUNDED" in waiting
    old = record("old-question", 5, 0, 200)
    done = record("completed", 1, 1, 300)
    assert "SUBAGENT_RUN_STATUS_SUCCESS" in done
    mock.restart()
    late = record("late-question", 5, 0, 500)
    mock.restart()
    corrected = record("corrected", 1, 2, 300)
    print(mock.mode, "older ignored", waiting == old, "terminal kept", done == late,
          "correction applied", "SUBAGENT_RUN_STATUS_ERROR" in corrected, flush=True)
    assert waiting == old and done == late
    assert "SUBAGENT_RUN_STATUS_ERROR" in corrected
    assert "completed_timestamp_ms: 300" in corrected and 'detail: "corrected"' in corrected


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Mock, exercise)
