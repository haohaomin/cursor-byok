"""Compare Grep context across live tool cards, history steps and model input."""
from contextlib import closing
import re
import sqlite3

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases, tool_history
from issue244_notifications import decode, values


class Model(ToolModel):
    tools = [("search", "Grep", {"pattern": "needle", "output_mode": "content", "-C": 2})]


def exercise(port, codec, mock, db, env):
    request = ('run_request {conversation_id:"search" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Find needle" '
               'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    result = r'''success {pattern:"needle" output_mode:"content"
      active_editor_result {content {total_lines:4 total_matched_lines:1
        matches {file:"src/a.rs"
            matches {line_number:1 content:"" is_context_line:true}
            matches {line_number:2 content:"  \t" is_context_line:true}
            matches {line_number:3 content:"needle_after_blank"}
            matches {line_number:4 content:"tail" is_context_line:true}}}}}'''
    cards, checkpoint = [], None
    for frame, append in frames(port, mock.mode, codec, request):
        if "exec_server_message {" in frame:
            assert "grep_args {" in frame and "needle" in frame
            uid = re.search(r"\bid: (\d+)", frame)
            append("exec_client_message {id:" + (uid[1] if uid else "0") +
                   ' exec_id:"search" grep_result {' + result + "}}")
        if "grep_tool_call {" in frame and "tool_call_completed {" in frame:
            cards.append(frame)
        if "conversation_checkpoint_update {" in frame:
            checkpoint = frame
    [card] = cards
    [turn] = values(checkpoint, "turns")
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        raw = decode(conn, codec, "ConversationTurnStructure", turn)
        steps = [decode(conn, codec, "ConversationStep", key) for key in values(raw, "steps")]
    [saved] = [step for step in steps if "grep_tool_call {" in step]
    seen, _ = tool_history(mock, db)
    assert len(seen) == 1 and "src/a.rs:3:needle_after_blank" in seen[0][1]
    print(mock.mode, "model matched, live and saved line numbers",
          [re.findall(r"\bline_number: (\d+)", frame) for frame in (card, saved)], flush=True)
    for frame in [card, saved]:
        assert "client_truncated: true" not in frame and "[truncated:" not in frame
        assert re.findall(r"\bline_number: (\d+)", frame) == ["1", "2", "3", "4"]
        assert values(frame, "content") == [b"  \t", b"needle_after_blank", b"tail"]


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Model, exercise)
