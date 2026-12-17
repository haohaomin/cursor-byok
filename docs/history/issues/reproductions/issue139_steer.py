"""Check the mode of an accepted live turn, its file tools and the next process."""
from contextlib import closing
import json
import re
import sqlite3

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases
from issue244_notifications import decode, values


class Model(ToolModel):
    tools = [("first", "Read", {"path": "/client/read.txt"}),
             ("second", "Read", {"path": "/client/read.txt"}),
             ("edit", "Write", {"path": "/client/main.rs", "contents": "blocked"}), None,
             ("retry", "Write", {"path": "/client/main.rs", "contents": "blocked"}), None]


def exercise(port, codec, mock, db, env):
    _, kind, target = mock.mode.split("-")
    base = 'run_request {conversation_id:"steer" requested_model {model_id:"test-model"} '
    initial = base + ('action {user_message_action {user_message {text:"start" '
                      'message_id:"initial" mode:AGENT_MODE_AGENT}}}}')
    turns, delivered, states = [], [], []
    reads = 0
    for frame, append in frames(port, mock.mode, codec, initial):
        if "exec_server_message {" in frame:
            assert reads < 2 and 'path: "/client/read.txt"' in frame and "read_args {" in frame, frame
            seq = re.search(r"\bid: (\d+)", frame)[1]
            call = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            reply = ('exec_client_message {id:' + seq + ' exec_id:' + call +
                     ' read_result {success {path:"/client/read.txt" content:"known"}}}')
            mode = "" if reads else "mode:AGENT_MODE_" + target.upper()
            user = ('user_message {message_id:"step-' + str(reads) + '" text:"step-' +
                    str(reads) + '" ' + mode + '}')
            if (kind == "inject") == (reads == 0):
                follow = ('inject_context_action {injection_id:"claim" expected_run_id:"' +
                          mock.mode + '" user_context {' + user + '}}')
            else:
                follow = 'user_message_action {' + user + '}'
            append(reply, "conversation_action {" + follow + "}")
            reads += 1
        if "context_injection_state {" in frame and "delivered {" in frame:
            delivered.append(values(frame, "injection_id")[0])
        if "conversation_checkpoint_update {" in frame:
            turns = values(frame, "turns")
            states.append((len(turns), re.search(r"^  mode: AGENT_MODE_(\w+)", frame, re.M)[1]))
            assert "file_states_v2 {" not in frame
    print(mock.mode, "states", states, "receipts", delivered, flush=True)
    expected = target.upper()
    assert len(delivered) == reads == 2 and len(turns) == 3
    assert all(mode == ("AGENT" if count == 1 else expected) for count, mode in states if count)
    assert len(mock.calls) == 4
    key = "messages" if mock.endpoint == CHAT else "input"
    for index in range(1, 4):
        before, after = [call[key] for call in mock.calls[index - 1:index + 1]]
        assert after[:len(before)] == before
        assert mock.calls[0]["tools"] == mock.calls[index]["tools"]
    reminder = target.capitalize() + " mode is active."
    for index in (1, 2):
        assert json.dumps(mock.calls[index][key]).count(reminder) == index
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        for index, ref in enumerate(turns):
            turn = decode(conn, codec, "ConversationTurnStructure", ref)
            user = decode(conn, codec, "UserMessage", values(turn, "user_message")[0])
            assert "mode: AGENT_MODE_" + (expected if index else "AGENT") in user
    mock.restart()
    fresh = base + 'action {user_message_action {user_message {text:"next" message_id:"fresh"}}}}'
    for frame, _ in frames(port, "fresh", codec, fresh):
        assert "exec_server_message {" not in frame, frame
        if "conversation_checkpoint_update {" in frame:
            assert "mode: AGENT_MODE_" + expected in frame
            latest = values(frame, "turns")
    assert latest[:-1] == turns and len(mock.calls) == 6
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        saved = dict(conn.execute("SELECT call_id, result_is_error FROM tool_round_calls"))
        assert saved == {"first": 0, "second": 0, "edit": 1, "retry": 1}, saved
    print(mock.mode, "original mode, two live messages, restart and both denied edits verified", flush=True)


if __name__ == "__main__":
    kinds = ["inject-ask", "user-ask", "inject-plan", "user-plan"]
    run_cases({CHAT: ["chat-" + m for m in kinds],
               RESPONSES: ["responses-" + m for m in kinds]}, Model, exercise)
