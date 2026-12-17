"""A stopped batch spans two runs. Send the original checkpoint with a new question."""
from contextlib import closing
import json
import re
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue172_stop import ROOT, STOP
from issue172_stop_edit import Batch
from issue244_notifications import decode, values


def reply(frame, name):
    assert "read_args {" in frame and f"/client/{name}" in frame, frame[:250]
    uid = re.search(r"\bid: (\d+)", frame)[1]
    eid = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
    return ("exec_client_message {id:" + uid + " exec_id:" + eid +
            ' read_result {success {path:"/client/' + name + '" content:"SAVED_' + name + '"}}}')


def exercise(port, codec, mock, db, env):
    mock.tools = [(name, "Read", dict(path="/client/" + name)) for name in ["first", "second"]]
    request = ROOT + ('action {user_message_action {user_message {text:"Read the files" '
                      'message_id:"initial" mode:AGENT_MODE_AGENT}}}}')
    staged = None
    seen = set()
    with closing(frames(port, "initial", codec, request)) as stream:
        for frame, append in stream:
            if "conversation_checkpoint_update {" in frame and "pending_tool_calls:" in frame:
                staged = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
            if "exec_server_message {" in frame:
                name = "first" if "/client/first" in frame else "second"
                assert name not in seen
                seen.add(name)
                if name == "first":
                    append(reply(frame, name))
            if staged and len(seen) == 2 and "tool_call_completed {" in frame:
                break
    assert staged and len(seen) == 2
    mock.restart()
    context = 'request_context {hooks_additional_context:"SPLIT_CONTEXT"}' if "context" in mock.mode else ""
    resume = ROOT + staged + 'action {resume_action {' + context + '}}}'
    sent = 0
    cancel = "cancel" in mock.mode
    for frame, append in frames(port, "resume", codec, resume, "run was cancelled"):
        if "exec_server_message {" in frame:
            assert sent == 0 and "/client/second" in frame
            sent += 1
            if cancel:
                append(STOP)
            else:
                append(reply(frame, "second"), STOP)
    assert sent == len(mock.calls) == 1
    mock.restart()
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        rows = conn.execute("SELECT call_id,result_content,result_is_error FROM tool_round_calls "
                            "WHERE status='completed' ORDER BY committed_checkpoint_id").fetchall()
        assert [(r[0], r[2]) for r in rows] == [("first", 0), ("second", int(cancel))], rows
        print(mock.mode, "saved", rows, flush=True)
    changed = "changed" in mock.mode
    if changed:
        assert "/client/second" in staged
        staged = staged.replace("/client/second", "/client/unrelated")
    follow = ROOT + staged + ('action {user_message_action {user_message {text:"Review the results" '
                              'message_id:"next" mode:AGENT_MODE_AGENT}}}}')
    checkpoint = ""
    for frame, _ in frames(port, "follow", codec, follow):
        assert "exec_server_message {" not in frame
        if "conversation_checkpoint_update {" in frame:
            checkpoint = frame
    assert len(mock.calls) == 2
    history = json.dumps(mock.calls[-1]["messages" if mock.endpoint == CHAT else "input"])
    assert history.count("Review the results") == 1
    for _, content, _ in rows:
        assert history.count(content) == int(not changed), (mock.mode, content, history[-550:])
    assert history.count("SPLIT_CONTEXT") == int(bool(context) and not changed)
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        old, new = values(checkpoint, "turns")
        for turn, expected in [(old, [] if changed else ["first", "second"]), (new, [])]:
            record = decode(conn, codec, "ConversationTurnStructure", turn)
            steps = [decode(conn, codec, "ConversationStep", ref) for ref in values(record, "steps")]
            # Count the outer ToolCall once. Some argument types repeat its ID.
            calls = [uid for step in steps for uid in re.findall(r'^  tool_call_id: "([^"]+)"$', step, re.M)]
            assert calls == expected, calls
    print(mock.mode, "matched follow-up", flush=True)


if __name__ == "__main__":
    modes = ["complete", "cancel", "context", "context-cancel", "context-changed"]
    run_cases({CHAT: ["chat-" + case for case in modes],
               RESPONSES: ["responses-" + case for case in modes]}, Batch, exercise)
