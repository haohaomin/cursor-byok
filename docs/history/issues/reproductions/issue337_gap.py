"""Check outstanding sequence numbers through local BidiAppend, RunSSE and mock HTTP."""
from contextlib import closing
import json
import sqlite3
import time

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases
from issue244_notifications import Mock, values
from issue337_replay import action, check_manager, read, TEXT

REQUEST = ('run_request {conversation_id:"delayed" requested_model {model_id:"test-model"} '
           'action {user_message_action {user_message {text:"start" message_id:"start" '
           'mode:AGENT_MODE_AGENT}}}}')


def delayed_order():
    yield 1
    yield 2
    time.sleep(3)
    yield 0


def exercise(port, codec, mock, db, env):
    missing = mock.mode.endswith("-missing")
    error = "timed out waiting for BidiAppend sequence 0" if missing else None
    start = time.monotonic()
    turns = 0
    confirmations = []
    state = None
    for frame, append in frames(port, "delayed", codec, REQUEST, error, initial_seq=int(missing)):
        if "turn_ended {" in frame:
            turns += 1
            if turns == 1:
                msg, _ = action("user", "delayed", "late")
                append("client_heartbeat {}", msg, msg, order=delayed_order())
        if "user_message_appended {" in frame:
            confirmations.append(values(frame, "message_id")[0])
        if "conversation_checkpoint_update {" in frame:
            state = frame
    elapsed = time.monotonic() - start
    if missing:
        assert not mock.calls and not turns and state is None and not confirmations
        assert 29 <= elapsed < 40, elapsed
    else:
        assert turns == 2 and confirmations == [b"late"] and len(values(state, "turns")) == 2
        check_manager("late", [["userMessageAppended", key.decode()] for key in confirmations])
        key = "messages" if mock.endpoint == CHAT else "input"
        assert [json.dumps(c[key]).count(TEXT) for c in mock.calls] == [0, 1]
    print(mock.mode, "turns", turns, "calls", len(mock.calls), "seconds", round(elapsed, 2), flush=True)


class ReadModel(ToolModel):
    tools = [("read", "Read", {"path": "/client/before"})]


def active(port, codec, mock, db, env):
    started = None
    for frame, append in frames(port, "active", codec, REQUEST, "timed out waiting for BidiAppend sequence"):
        if "exec_server_message {" in frame:
            assert started is None
            started = time.monotonic()
            # Keep a result buffered behind a missing earlier heartbeat.
            append("client_heartbeat {}", read(frame, "before"), order=[1])
        assert "turn_ended {" not in frame
    elapsed = time.monotonic() - started
    assert len(mock.calls) == 1 and 29 <= elapsed < 40, elapsed
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        for _ in range(100):
            rows = conn.execute("SELECT status FROM runs WHERE cursor_request_id='active'").fetchall()
            if rows == [("cancelled",)]:
                break
            time.sleep(0.05)
        assert rows == [("cancelled",)], rows
    print(mock.mode, "cancelled with buffered Read, seconds", round(elapsed, 2), flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat-delayed", "chat-missing"], RESPONSES: ["responses-delayed"]}, Mock, exercise)
    run_cases({CHAT: ["chat-active"]}, ReadModel, active)
