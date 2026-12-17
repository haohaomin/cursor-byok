"""Replay a public gh JSON sample and a controlled CJK variant through local Connect."""
from contextlib import closing
from hashlib import sha256
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import sys

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases, tool_history
from issue244_notifications import decode, values


class Model(ToolModel):
    tools = [("json", "Shell", {"command": "printf sample", "block_until_ms": 10000})]


def client(payload):
    script = Path(__file__).with_name("issue301_shell_stream.mjs")
    return json.loads(subprocess.check_output(
        ["node", script, "--wire"], input=json.dumps(payload).encode()).splitlines()[-1])


def exercise(port, codec, mock, db, env):
    data = sample
    if mock.mode.endswith("cjk"):
        # The first 8192-byte chunk ends after the first byte of a three-byte character.
        data = (b'[{"body":"' + b'a' * (8191 - len(b'[{"body":"')) +
                "中🙂文".encode() + b'"},' + sample[1:])
        assert len(json.loads(data)) == 31 and data[8191:8194] == "中".encode()
    chunks = client({"input": data.decode()})
    assert "".join(chunks).encode() == data
    request = ('run_request {conversation_id:"json" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Return a JSON sample" '
               'message_id:"sample" mode:AGENT_MODE_AGENT}}}}')
    deltas, cards, turns = [], [], []
    for frame, append in frames(port, mock.mode, codec, request):
        if "exec_server_message {" in frame:
            assert "shell_stream_args {" in frame
            number = re.search(r"\bid: (\d+)", frame)[1]
            prefix = "exec_client_message {id:" + number + " shell_stream {"
            for chunk in chunks:
                append(prefix + "stdout {data:" + json.dumps(chunk, ensure_ascii=False) + "}}}")
            append(prefix + "exit {code:0}}}")
            append("exec_client_control_message {stream_close {id:" + number + "}}")
        if "shell_tool_call_delta {" in frame:
            deltas.extend(values(frame, "content"))
        if "tool_call_completed {" in frame:
            cards.append(frame)
        if "conversation_checkpoint_update {" in frame:
            turns = values(frame, "turns")
    assert b"".join(deltas) == data and len(cards) == len(turns) == 1
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        turn = decode(conn, codec, "ConversationTurnStructure", turns[0])
        steps = [decode(conn, codec, "ConversationStep", key) for key in values(turn, "steps")]
        saved, = [step for step in steps if "shell_tool_call {" in step]
    stdout, = values(cards[0], "stdout")
    combined, = values(cards[0], "interleaved_output")
    assert values(saved, "stdout") == [stdout] and values(saved, "interleaved_output") == [combined]
    assert combined.startswith(data[:512]) and combined.endswith(data[-512:])
    assert b"[truncated:" in combined and b"[truncated:" in stdout
    if mock.mode.endswith("cjk"):
        assert "中🙂文".encode() in combined
    rendered = client({"stdout": stdout.decode(), "interleavedOutput": combined.decode()})
    assert rendered.encode() == combined
    seen, _ = tool_history(mock, db)
    assert len(seen) == 1 and seen[0][0] == "json" and stdout.decode() in seen[0][1]
    print(mock.mode, "chunks", len(chunks), "live", len(data), "card", len(combined),
          "stdout", len(stdout), "replay, conversion and model matched", flush=True)


if __name__ == "__main__":
    sample = Path(sys.argv[1]).read_bytes()
    assert sample.startswith(b"[") and len(json.loads(sample)) == 30 and len(sample.splitlines()) == 1
    assert len(sample) > 32768
    print("sample", len(sample), sha256(sample).hexdigest(), flush=True)
    run_cases({CHAT: ["chat", "chat-cjk"], RESPONSES: ["responses", "responses-cjk"]}, Model, exercise)
