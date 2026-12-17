"""PR 485. Vary run IDs independently of the child message and its checkpoint."""
from contextlib import closing
import json
import sqlite3
from time import monotonic

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases
from issue244_notifications import decode, values


class Mock(ToolModel):
    tools = [None] * 4

    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    start = monotonic()

    def send(name, run_id, checkpoint="", message_id="", root=False):
        request = ['run_request {requested_model {model_id:"test-model"}', checkpoint]
        request.append('conversation_id:"root"' if root else 'conversation_id:"child" subagent_type_name:"explore"')
        if run_id:
            request.append("run_id:" + json.dumps(run_id))
        request.append('action {user_message_action {user_message {text:"Review" mode:AGENT_MODE_AGENT')
        if message_id:
            request.append("message_id:" + json.dumps(message_id))
        request.append("}}}}")
        state = None
        for frame, _ in frames(port, name, codec, " ".join(request), "has no message_id" if root else None):
            if "conversation_checkpoint_update {" in frame:
                state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
        if root:
            assert not mock.calls
            return
        assert state is not None
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
            turn = decode(conn, codec, "ConversationTurnStructure", values(state, "turns")[-1])
            user = decode(conn, codec, "UserMessage", values(turn, "user_message")[0])
            identity, = values(user, "message_id")
            count, = conn.execute("SELECT COUNT(*) FROM messages WHERE message_id LIKE 'runtime:%'").fetchone()
        return state, identity, count

    send("invalid-root", "root-run", root=True)
    first, user, count = send("first", "child-run-A")
    assert user and count == 1 and len(values(first, "turns")) == 1
    _, retry, count = send("retry", "child-run-B")
    assert user == retry and count == 1, (user == retry, count)
    mock.restart()
    second, new, count = send("second", "child-run-A", first)
    assert new and new != user and count == 2 and len(values(second, "turns")) == 2
    third, supplied, count = send("third", None, second, "client-chosen")
    assert supplied == b"client-chosen" and count == 3 and len(values(third, "turns")) == 3
    key = "messages" if mock.endpoint == CHAT else "input"
    a, b, c, d = [call[key] for call in mock.calls]
    assert a == b and c[:len(a)] == a and d[:len(c)] == c and len(a) < len(c) < len(d)
    print(mock.mode, "root rejected, 4 child calls, 3 saved inputs, prefix intact",
          round(monotonic() - start, 3), "seconds", flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Mock, exercise)
