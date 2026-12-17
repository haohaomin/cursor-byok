"""Verify Glob result aggregation in both transports without touching workspace files."""
from contextlib import closing
import re
import sqlite3

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases, tool_history
from issue244_notifications import decode, values


class Model(ToolModel):
    tools = [("glob", "Glob", {"target_directory": "src", "glob_pattern": "**/*.rs"})]


def exercise(port, codec, mock, db, env):
    request = ('run_request {conversation_id:"glob" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Find rust files" '
               'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    result = '''success {path:"src" output_mode:"files_with_matches"
      workspace_results {key:"/project/z" value {files {files:"src/common.rs" files:"src/z.rs"
        total_files:4 ripgrep_truncated:true}}}
      workspace_results {key:"/project/a" value {files {files:"src/common.rs" files:"src/a.rs"
        total_files:5 client_truncated:true}}}}'''
    cards, checkpoint = [], None
    for frame, append in frames(port, mock.mode, codec, request):
        if "exec_server_message {" in frame:
            assert "grep_args {" in frame and 'glob: "**/*.rs"' in frame
            uid = re.search(r"\bid: (\d+)", frame)
            append("exec_client_message {id:" + (uid[1] if uid else "0") +
                   ' exec_id:"glob" grep_result {' + result + "}}")
        if "glob_tool_call {" in frame and "tool_call_completed {" in frame:
            cards.append(frame)
        if "conversation_checkpoint_update {" in frame:
            checkpoint = frame
    [card] = cards
    [turn] = values(checkpoint, "turns")
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        raw = decode(conn, codec, "ConversationTurnStructure", turn)
        steps = [decode(conn, codec, "ConversationStep", key) for key in values(raw, "steps")]
    [saved] = [step for step in steps if "glob_tool_call {" in step]
    seen, _ = tool_history(mock, db)
    [(uid, text)] = seen
    assert uid == "glob" and text.count("src/common.rs") == 2
    assert text.index("[workspace: /project/a]") < text.index("[workspace: /project/z]")
    assert "src/a.rs" in text and "src/z.rs" in text
    for frame in [card, saved]:
        print(mock.mode, values(frame, "files"), values(frame, "pattern"), flush=True)
        assert values(frame, "files") == [b"common.rs", b"a.rs", b"common.rs", b"z.rs"]
        assert values(frame, "pattern") == [b"**/*.rs"] and "total_files: 9" in frame
        assert "ripgrep_truncated: true" in frame and "client_truncated: true" in frame


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Model, exercise)
