"""Check same-batch replies, steering and late metadata against a real local server."""
from contextlib import closing
import json
import re
import sqlite3
import subprocess
import time

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases, tool_history
from issue244_notifications import values, decode

CASES = ["file", "status", "pending", "transcript"]


class Mock(ToolModel):
    tools = [("file", "Read", {"path": "/client/result.txt"})] + [
        (name, "Await", {"task_id": "child", "block_until_ms": 0}) for name in CASES[1:]
    ]


def exercise(port, codec, mock, db, env):
    request = ('run_request {conversation_id:"received" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Read before steering" '
               'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    cards, users, aborted, turns = [], [], [], []
    delivered = []
    replays = []
    late = None
    started = None
    for frame, append in frames(port, mock.mode, codec, request):
        if "exec_server_message {" in frame:
            case = CASES[len(cards)]
            uid = re.search(r"\bid: (\d+)", frame)[1]
            exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            prefix = "exec_client_message {id:" + uid + " exec_id:" + exec_id
            message = ('user_message {text:"after-' + case + '" message_id:"steer-' +
                       case + '" mode:AGENT_MODE_AGENT}')
            steer = 'conversation_action {user_message_action {' + message + '}}'
            claim = ('conversation_action {inject_context_action {injection_id:"claim-' + case +
                     '" expected_run_id:"' + mock.mode + '" user_context {' + message + '}}}')
            if "subagent_await_args {" in frame:
                assert case != "file"
                status = (prefix + ' subagent_await_result {complete {agent_id:"child" '
                          'transcript_path:"/client/' + case + '.jsonl"}}}')
                if case == "status":
                    replays.append(claim.replace("claim-status", "claim-after-commit"))
                    append(status, steer, claim, claim)
                elif case == "pending":
                    # Both earlier messages have committed. A new claim ID for
                    # the ordinary message must not abort the next tool.
                    append(*replays, status)
                else:
                    append(status)
            else:
                assert "read_args {" in frame
                path = "/client/result.txt" if case == "file" else "/client/" + case + ".jsonl"
                assert path in frame, frame
                read = (prefix + ' read_result {success {path:"' + path +
                        '" file_size:21 content:"received-before-steer"}}}')
                if case == "pending":
                    late = uid, read
                    started = time.monotonic()
                    append(steer)
                else:
                    if case == "file":
                        replays.append(steer)
                        append(read, claim, steer, steer)
                    else:
                        append(read, steer)
        if "exec_server_control_message {" in frame:
            uid = re.search(r"\bid: (\d+)", frame)[1]
            if late and uid == late[0]:
                aborted.append(uid)
                append(late[1])
        if "context_injection_state {" in frame and "delivered {" in frame:
            delivered.append(values(frame, "injection_id")[0].decode())
        if "conversation_checkpoint_update {" in frame:
            turns = values(frame, "turns")
        if "tool_call_completed {" in frame:
            if len(cards) == 2:
                delay = time.monotonic() - started
                assert delay < 5, delay
            cards.append(frame)
        if "user_message_appended {" in frame:
            users.append(re.search(r'text: "after-(\w+)"', frame)[1])
    assert len(cards) == len(CASES) and users == CASES and len(aborted) == 1
    assert delivered == ["claim-file", "user-message:steer-status", "claim-status",
                         "claim-after-commit", "user-message:steer-pending",
                         "user-message:steer-transcript"], delivered
    assert len(mock.calls) == len(CASES) + 1
    seen, saved = tool_history(mock, db)
    assert [row[0] for row in seen] == CASES and all(not row[2] for row in saved)
    key = "messages" if mock.endpoint == CHAT else "input"
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        typed = dict(conn.execute("SELECT call_id, tool_call FROM cursor_tool_completions"))
        owners = []
        for key_id in turns:
            turn = decode(conn, codec, "ConversationTurnStructure", key_id)
            user = decode(conn, codec, "UserMessage", values(turn, "user_message")[0])
            assert ("turn_steer: true" in user) == (values(user, "message_id") == [b"steer-file"])
            steps = [decode(conn, codec, "ConversationStep", step) for step in values(turn, "steps")]
            owners.append((values(user, "message_id")[0].decode(), [
                values(step, "tool_call_id")[0].decode() for step in steps if "tool_call {" in step
            ], any('text: "Done"' in step for step in steps)))
        print(mock.mode, "checkpoint turns", owners, flush=True)
        assert owners == [(user, [case], False) for user, case in zip(
            ["start", "steer-file", "steer-status", "steer-pending"], CASES
        )] + [("steer-transcript", [], True)]
    assert set(typed) == set(CASES)
    for index, (case, text) in enumerate(seen):
        history = json.dumps(mock.calls[index + 1][key])
        marker = "received-before-steer" if not index else f"/client/{case}.jsonl"
        for prior in CASES[:index + 1]:
            assert history.count("after-" + prior) == 1
        assert history.index(marker) < history.index("after-" + case)
        stored = subprocess.check_output([*codec, "--decode=agent.v1.ToolCall"], input=typed[case]).decode()
        assert marker in stored and marker in cards[index]
        if index:
            result = json.loads(text)
            assert result["status"] == "completed"
            assert result["output_length"] == (21 if case == "transcript" else 0)
            assert "await_tool_call {" in stored and "complete {" in stored
    print(mock.mode, "4 results, 4 cards, 4 follow-ups, 5 model calls, 1 late reply",
          "steer to card", round(delay * 1000), "ms", flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Mock, exercise)
