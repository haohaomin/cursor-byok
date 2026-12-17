"""Deliver a same-time correction while the parent is waiting for its model."""
from contextlib import closing
import json
import sqlite3
import subprocess

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_notifications import Mock

ROOT = 'run_request {conversation_id:"parent" requested_model {model_id:"test-model"} '
OLD = ('conversation_state {mode:AGENT_MODE_AGENT subagent_runs_by_parent_tool_call_id {'
       'key:"task-call" value {parent_tool_call_id:"task-call" subagent_id:"worker" '
       'status:SUBAGENT_RUN_STATUS_SUCCESS completed_timestamp_ms:300 completion_reason:1 '
       'detail:"old-result"}}} ')


def read_run(db, codec):
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        data, = conn.execute("SELECT state FROM cursor_subagent_runs "
                             "WHERE parent_tool_call_id='task-call'").fetchone()
    return subprocess.check_output([*codec, "--decode=agent.v1.SubagentRunState"], input=data).decode()


def correct(port, codec, db):
    request = ROOT + ('action {background_task_completion_action {request_context {} completions {'
                      'task_id:"worker" subagent_id:"worker" tool_call_id:"task-call" kind:2 '
                      'status:2 reason:1 completed_at_ms:300 title:"Correction" detail:"corrected-result" '
                      'record_only:true}}}}')
    replies = [f for f, _ in frames(port, "side", codec, request)]
    assert len(replies) == 1 and "turn_ended {" in replies[0], replies
    assert 'detail: "corrected-result"' in read_run(db, codec)


class GatedMock(Mock):
    def do_POST(self):
        if not self.server.calls:
            try:
                self.server.correct()
            except Exception as error:
                self.server.failure = error
        super().do_POST()


def exercise(port, codec, mock, db, env):
    mock.correct = lambda: correct(port, codec, db)
    mock.failure = None
    for index in range(2):
        if index:
            mock.restart()
        uid = f"parent-{index}"
        request = ROOT + OLD + ('action {user_message_action {request_context {} user_message {'
                                f'text:"Continue {index}" message_id:"{uid}" mode:AGENT_MODE_AGENT'
                                '}}}}')
        updates = []
        for frame, _ in frames(port, uid, codec, request):
            assert "exec_server_message {" not in frame, frame[:250]
            if "conversation_checkpoint_update {" in frame:
                updates.append(frame)
        if mock.failure:
            raise mock.failure
        saved = read_run(db, codec)
        print(mock.mode, uid, "model requests", len(mock.calls), "saved", saved.strip(), flush=True)
        assert len(mock.calls) == index + 1
        assert updates
        for result in (updates[-1], saved):
            assert "status: SUBAGENT_RUN_STATUS_ERROR" in result
            assert "completed_timestamp_ms: 300" in result
            assert 'detail: "corrected-result"' in result
            assert "old-result" not in result
    key = "messages" if mock.endpoint == CHAT else "input"
    first, second = (call[key] for call in mock.calls)
    assert second[:len(first)] == first
    assert "corrected-result" not in json.dumps(second)
    assert "old-result" not in json.dumps(second)
    assert all(json.dumps(second).count(f"Continue {i}") == 1 for i in [0, 1])


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, GatedMock, exercise)
