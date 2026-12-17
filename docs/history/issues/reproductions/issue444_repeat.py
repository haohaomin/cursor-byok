"""Two live inputs, two context refusals and recovery with an old summary."""
from contextlib import closing
import json
import sqlite3

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases
from issue244_notifications import decode, values
from issue337_replay import action, read, TEXT


class Model(ToolModel):
    tools = [("before", "Read", {"path": "/client/before"})] + [None] * 8

    def reply_frames(self, reply):
        step = len(self.server.calls)
        if self.server.mode.endswith("empty"):
            if step == 1:
                yield {"type": "error", "code": "context_length_exceeded", "message": "input refused"}
            else:
                yield reply
            return
        if step in (2, 5):
            yield {"type": "error", "code": "context_length_exceeded", "message": "input refused"}
        elif step == 4:
            yield {"type": "error", "code": "invalid_prompt", "message": "after-summary"}
        elif step in (3, 6):
            text = "FIRST_DIGEST" if step == 3 else "SECOND_DIGEST"
            if self.path == CHAT:
                reply["choices"][0]["delta"]["content"] = text
            else:
                reply["response"]["output"][0]["content"][0]["text"] = text
            yield reply
        else:
            yield reply

    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    empty = mock.mode.endswith("empty")
    base = 'run_request {conversation_id:"test" requested_model {model_id:"test-model"} '
    req = base + ('action {user_message_action {user_message {text:"CURRENT_GOAL" '
                  'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    one, first = action("user", "before", "update")
    two, second = action("inject", "before", "latest")
    two = two.replace(TEXT, "LATEST_CHANGE")
    delivered, state = [], ""
    error = "no conversation history can be compacted" if empty else "after-summary"
    for frame, append in frames(port, "before", codec, req, error):
        if "exec_server_message {" in frame:
            assert not empty
            append(read(frame, "before"), one, two)
        if "context_injection_state {" in frame and "delivered {" in frame:
            delivered.append(values(frame, "injection_id")[0].decode())
        if "conversation_checkpoint_update {" in frame:
            state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
    assert state and delivered == ([] if empty else [first, second]), (delivered, len(mock.calls))
    mock.restart()
    request = base + state + " action {resume_action {}}}"
    output = [f for f, _ in frames(port, "resume", codec, request)]
    assert not any("exec_server_message {" in f for f in output)
    state = [f for f in output if "conversation_checkpoint_update {" in f][-1]
    key = "messages" if mock.endpoint == CHAT else "input"
    histories = [json.dumps(call[key]) for call in mock.calls]
    if empty:
        assert len(histories) == 2
        original, resumed = (call[key] for call in mock.calls)
        assert resumed[:-1] == original and "<resume>" in json.dumps(resumed[-1])
        assert histories[1].count("CURRENT_GOAL") == 1
        assert "CURRENT_GOAL" in histories[0] and "summary_archive:" not in state
        print(mock.mode, "no digest or data loss without prior history", flush=True)
        return
    assert len(histories) == 7, len(histories)
    markers = ["CURRENT_GOAL", TEXT, "LATEST_CHANGE"]
    for i in (1, 3, 4, 6):
        text = histories[i]
        assert all(text.count(token) == 1 for token in markers), (i, [text.count(t) for t in markers])
        assert text.index(markers[0]) < text.index(markers[1]) < text.index(markers[2])
    for i in (2, 5):
        assert not any(token in histories[i] for token in markers)
    assert "value-before" in histories[2] and "value-before" not in histories[5]
    assert "FIRST_DIGEST" in histories[5] and "FIRST_DIGEST" not in histories[6]
    assert "SECOND_DIGEST" in histories[6]
    archives = values(state, "summary_archives")
    assert len(archives) == 2
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        for archive_id, marker in zip(archives, [b"FIRST_DIGEST", b"SECOND_DIGEST"]):
            archive = decode(conn, codec, "ConversationSummaryArchive", archive_id)
            [ref] = values(archive, "summary_message")
            blob, = conn.execute("SELECT data FROM blobs WHERE blob_id=?", (ref,)).fetchone()
            assert marker in blob
        assert conn.execute("SELECT call_id,result_is_error FROM tool_round_calls").fetchall() == [("before", 0)]
    print(mock.mode, "two distinct archives, two ordered live inputs, one read", flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat-twice", "chat-empty"],
               RESPONSES: ["responses-twice", "responses-empty"]}, Model, exercise)
