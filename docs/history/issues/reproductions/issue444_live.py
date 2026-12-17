"""A live correction immediately before context rejection must survive compaction and restart."""
from contextlib import closing
import json
import sqlite3

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases
from issue244_notifications import decode, values
from issue337_replay import action, read, TEXT
from issue373_overflow import Mock


class Provider(Mock, ToolModel):
    tools = [("before", "Read", {"path": "/client/before"})]

    def do_POST(self):
        if not self.server.calls:
            return ToolModel.do_POST(self)
        super().do_POST()


def exercise(port, codec, mock, db, env):
    mode = mock.mode.split("-")[-1]
    base = 'run_request {conversation_id:"test" requested_model {model_id:"test-model"} '
    req = base + ('action {user_message_action {user_message {text:"CURRENT_GOAL" '
                  'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    msg, receipt = action(mode, "before", "update")
    delivered, state = [], ""
    for frame, append in frames(port, "before", codec, req, "after-summary"):
        if "exec_server_message {" in frame:
            append(read(frame, "before"), msg)
        if "context_injection_state {" in frame and "delivered {" in frame:
            delivered.append(values(frame, "injection_id")[0].decode())
        if "conversation_checkpoint_update {" in frame:
            state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
    assert delivered == [receipt] and len(mock.calls) == 4, (delivered, len(mock.calls))
    mock.restart()
    request = base + state + " action {resume_action {}}}"
    output = [f for f, _ in frames(port, "resume", codec, request)]
    assert not any("exec_server_message {" in f for f in output)
    assert len(mock.calls) == 5
    key = "messages" if mock.endpoint == CHAT else "input"
    _, rejected, summary, failed, resumed = (call[key] for call in mock.calls)
    texts = [json.dumps(history) for history in [rejected, summary, failed, resumed]]
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        [archive_id] = values(state, "summary_archive")
        archive = decode(conn, codec, "ConversationSummaryArchive", archive_id)
        [ref] = values(archive, "summary_message")
        blob, = conn.execute("SELECT data FROM blobs WHERE blob_id=?", (ref,)).fetchone()
        assert ref in values(state, "root_prompt_messages_json")
    counts = [s.count(TEXT) for s in texts]
    print(mock.mode, "followup counts", counts, "archive points to", json.loads(blob).get("id"), flush=True)
    assert counts == [1, 0, 1, 1]
    assert b"DURABLE_SUMMARY" in blob
    assert resumed[:len(failed)] == failed
    assert "value-before" in texts[1] and "CURRENT_GOAL" not in texts[1]
    for history in texts[2:]:
        assert history.count("DURABLE_SUMMARY") == history.count("CURRENT_GOAL") == 1
        assert history.index("CURRENT_GOAL") < history.index(TEXT)
        assert "value-before" not in history


if __name__ == "__main__":
    run_cases({CHAT: ["chat-user", "chat-inject"],
               RESPONSES: ["responses-user", "responses-inject"]}, Provider, exercise)
