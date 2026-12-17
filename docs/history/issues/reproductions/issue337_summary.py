"""Follow-up and cancellation at the first blob of an automatic summary."""
from contextlib import closing
import json
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue172_stop import STOP
from issue244_notifications import values
from issue337_replay import TEXT, action, read
from issue504_compaction import Compact


class Provider(Compact):
    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    kind, phase = mock.mode.split("-")[-2:]
    mock.tools = [("before", "Read", {"path": "/client/before"})] + [None]*10
    base = 'run_request {conversation_id:"history" requested_model {model_id:"test-model"} '
    start = base + ('action {user_message_action {user_message {text:"ORIGINAL_GOAL" '
                    'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    msg, receipt = action(kind, "initial", "correction")
    sent = False

    def respond(frame, ack):
        nonlocal sent
        if not sent and len(mock.calls) >= 3:
            sent = True
            if phase == "stop":
                return (msg, msg, STOP, ack)
            if phase == "late":
                return (STOP, msg, msg, ack)
            return (msg, msg, ack)
        return (ack,)

    def status(frame):
        kinds = ("queued", "delivered", "queued_for_next_turn", "cancelled", "rejected")
        return values(frame, "injection_id")[0].decode(), next(k for k in kinds if k + " {" in frame)

    events, state = [], ""
    for frame, append in frames(port, "initial", codec, start, "run was cancelled" if phase != "live" else None,
                                reply_set=respond):
        if "exec_server_message {" in frame:
            append(read(frame, "before"))
        if "context_injection_state {" in frame:
            events.append(status(frame))
        if "conversation_checkpoint_update {" in frame:
            state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
    assert sent
    key = "messages" if mock.endpoint == CHAT else "input"
    def counts():
        return [tuple(json.dumps(call[key]).count(t) for t in ("DIGEST_ONE", "ORIGINAL_GOAL", TEXT, "value-before")) for call in mock.calls]
    print(mock.mode, "initial", events, "archive", len(values(state,"summary_archives")), "calls", counts(), flush=True)
    mock.restart()
    prior = state if '-wire-' in mock.mode else ''
    retried, state = [], ""
    retry, _ = action(kind, "restart", "correction")
    for frame, append in frames(port, "restart", codec, base + prior + " action {resume_action {}}}", queued=(retry,retry)):
        assert "exec_server_message {" not in frame
        if "context_injection_state {" in frame:
            retried.append(status(frame))
        if "conversation_checkpoint_update {" in frame:
            state = frame
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        rows = conn.execute("SELECT status FROM runs ORDER BY rowid").fetchall()
    print(mock.mode, "resume", retried, "archive", len(values(state,"summary_archives")), "calls", counts(), rows, flush=True)
    delivered = (receipt, "delivered")
    queued = (receipt, "queued")
    assert events == ([queued, delivered] if phase == "live" else [(receipt, "rejected")]), events
    assert retried == ([delivered] if phase == "live" else [queued, delivered]), retried
    assert rows == [("completed" if phase == "live" else "cancelled",), ("completed",)]
    assert len(values(state, "summary_archives")) == 1
    assert counts() == [(0,1,0,0), (0,1,0,1), (0,0,0,1)] + [(1,1,1,0)] * (2 if phase == "live" else 1)


if __name__ == "__main__":
    modes = [src+"-"+kind+"-"+phase for src in ("wire", "local") for kind in ("user","inject") for phase in ("live","stop","late")]
    run_cases({CHAT: ["chat-" + m for m in modes], RESPONSES: ["responses-" + m for m in modes]}, Provider, exercise)
