"""Alternate original and intermediate checkpoints across two resumed Hook contexts."""
from contextlib import closing
import json
import re
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue172_resume_context import Provider
from issue172_stop import ROOT


class History(Provider):
    @property
    def tools(self):
        seed = [("seed-read", "Read", {"path": "/client/seed.txt"}), None]
        return (seed if self.server.mode.endswith("seed") else []) + super().tools + [None]


def read(frame, append, file, text):
    assert "read_args {" in frame and f'path: "/client/{file}.txt"' in frame
    uid = re.search(r"\bid: (\d+)", frame)[1]
    eid = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
    append(f'exec_client_message {{id:{uid} exec_id:{eid} read_result {{success {{path:"/client/{file}.txt" '
           f'file_size:{len(text)} content:"{text}"}}}}}}')


def resume(state, marker):
    context = 'request_context {hooks_additional_context:"' + marker + '"}' if marker else ""
    return ROOT + state + 'action {resume_action {' + context + '}}}'


def exercise(port, codec, mock, db, env):
    prefix = mock.mode.endswith("seed")
    key = "messages" if mock.endpoint == CHAT else "input"
    initial = ""
    if prefix:
        user = ROOT + ('action {user_message_action {user_message {text:"Seed first" '
                       'message_id:"seed" mode:AGENT_MODE_AGENT}}}}')
        for frame, append in frames(port, "seed", codec, user):
            if "exec_server_message {" in frame:
                read(frame, append, "seed", "OLDER_RESULT")
            if "conversation_checkpoint_update {" in frame:
                initial = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
        assert initial and "pending_tool_calls:" not in initial and len(mock.calls) == 2
        mock.restart()

    def disconnect(uid, request, dispatched):
        staged = None
        seen = False
        with closing(frames(port, uid, codec, request)) as stream:
            for frame, _ in stream:
                if "conversation_checkpoint_update {" in frame:
                    assert "pending_tool_calls:" in frame or dispatched
                    if "pending_tool_calls:" in frame:
                        staged = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
                if "exec_server_message {" in frame:
                    seen = True
                if staged and (not dispatched or seen):
                    break
        assert staged and seen == dispatched
        mock.restart()
        return staged

    start = ROOT + initial + ('action {user_message_action {user_message {text:"Check later" '
                              'message_id:"later" mode:AGENT_MODE_AGENT}}}}')
    first = disconnect("staged", start, True)
    base_calls = 3 if prefix else 1
    assert len(mock.calls) == base_calls
    a = disconnect("stage-a", resume(first, "SNAPSHOT_A"), False)
    b = disconnect("stage-b", resume(a, "SNAPSHOT_B"), False)
    executed = 0
    retries = [(b, "SNAPSHOT_B"), (first, None), (a, None), (b, "SNAPSHOT_A")]
    for index, (state, marker) in enumerate(retries):
        ended = 0
        for frame, append in frames(port, f"retry-{index}", codec, resume(state, marker)):
            if "exec_server_message {" in frame:
                assert index == 0 and executed == 0
                read(frame, append, "result", "RESULT_ONCE")
                executed += 1
            ended += "turn_ended {" in frame
        assert executed == ended == 1 and len(mock.calls) == base_calls + index + 1
        last, prior = mock.calls[-1][key], mock.calls[-2][key]
        assert last[:len(prior)] == prior
        text = json.dumps(last)
        markers = ["OLDER_RESULT", "RESULT_ONCE", "SNAPSHOT_A", "SNAPSHOT_B"]
        assert [text.count(x) for x in markers] == [int(prefix), 1, 1 + int(index == 3), 1]
        mock.restart()
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        rows = conn.execute("SELECT call_id, result_is_error FROM tool_round_calls "
                            "WHERE status='completed' ORDER BY call_id").fetchall()
    assert rows == ([("job", 0), ("seed-read", 0)] if prefix else [("job", 0)])
    print(mock.mode, "one execution, exact prefixes, A/B/A", flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat-seed", "chat-fresh"],
               RESPONSES: ["responses-seed", "responses-fresh"]}, History, exercise)
