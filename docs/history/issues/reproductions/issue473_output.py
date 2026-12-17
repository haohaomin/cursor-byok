"""Verify client Read limits, a scripted retry, an empty file and a blank line."""
import json
import re

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases, tool_history

READS = [
    ("/client/large.md", {}, 'file_size:400000 total_lines:4 content:"partial" truncated:true'),
    ("/client/large.md", {"offset": 2, "limit": 1},
     'file_size:400000 total_lines:4 content:"second" range_applied:true'),
    ("/client/empty.md", {}, 'total_lines:1 content:""'),
    ("/client/large.md", {"offset": 4, "limit": 1},
     'file_size:400000 total_lines:4 content:"" range_applied:true'),
]


class Mock(ToolModel):
    tools = [(f"read_{i}", "Read", {"path": path, **window})
             for i, (path, window, _) in enumerate(READS)]


def exercise(port, codec, mock, db, env):
    request = ('run_request {conversation_id:"read" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Read test files" '
               'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    cards, n, turns = [], 0, 0
    for frame, append in frames(port, mock.mode, codec, request):
        if "exec_server_message {" in frame:
            path, window, result = READS[n]
            assert "read_args {" in frame and path in frame
            assert all(f"{name}: {value}" in frame for name, value in window.items())
            uid = re.search(r"\bid: (\d+)", frame)
            exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            append("exec_client_message {id:" + (uid[1] if uid else "0") +
                   " exec_id:" + exec_id + " read_result {success {path:" +
                   json.dumps(path) + " " + result + "}}}")
            n += 1
        if "read_tool_call {" in frame and "result {" in frame:
            cards.append(frame)
        turns += int("turn_ended {" in frame)
    assert turns == 1 and len(cards) == n == len(READS)
    assert "exceeded_limit: true" in cards[0] and "partial" not in cards[0]
    assert "start_line: 2" in cards[1] and 'content: "second"' in cards[1]
    assert "is_empty: true" in cards[2]
    assert "is_empty: true" not in cards[3] and "start_line: 4" in cards[3]
    assert len(mock.calls) == n + 1
    seen, saved = tool_history(mock, db)
    print(mock.mode, "model", seen, "saved", saved)
    assert [r[2] for r in saved] == [1, 0, 0, 0]
    assert [r[0] for r in seen] == [f"read_{i}" for i in range(n)]
    assert "offset" in seen[0][1] and "limit" in seen[0][1] and "partial" not in seen[0][1]
    assert [r[1] for r in seen[1:]] == ["second", "File is empty.", ""]


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Mock, exercise)
