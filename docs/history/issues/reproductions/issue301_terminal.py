"""Compare a Shell stream to the model, terminal card and checkpoint after restart."""
from contextlib import closing
import json
import re
import sqlite3
import sys

from cursor_loopback import CHAT, RESPONSES, frames, run_cases, tool_history
from issue244_notifications import decode, values
from issue301_json import Model, client

CASES = ("success", "failure", "silent", "timeout", "abort", "close", "throw", "direct", "nonzero", "buffered", "json")
ROOT = 'run_request {conversation_id:"terminal" requested_model {model_id:"test-model"} '


def exercise(port, codec, mock, db, env):
    case = mock.mode.split("-")[-1]
    request = ROOT + ('action {user_message_action {user_message {text:"Inspect output" '
                      'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    path = db.parent / "输出记录.txt"
    text = "" if case == "silent" else "开始" + "中文🙂" * 4700 + "末尾"
    combined = "警告" + text + "结束" if text else ""
    direct = case in ("direct", "nonzero", "buffered", "json")
    if direct:
        text = "中🙂" * 2800 + "TAIL"
        combined = "warning " + text + " end"
    if case == "json":
        combined = json.dumps([{"name": "example", "stdout": text, "stderr": "warning"}],
                              ensure_ascii=False, indent=2) + "\n"
        assert 16384 < len(combined.encode()) < 32768
    path.write_text(combined)
    location = (' output_location {file_path:' + json.dumps(str(path), ensure_ascii=False) +
                ' size_bytes:' + str(path.stat().st_size) + ' line_count:1}') if text else ""
    if case == "json":
        location = ""
    cards, turns, live = [], [], []
    for frame, append in frames(port, mock.mode, codec, request):
        if "exec_server_message {" in frame:
            assert "shell_stream_args {" in frame
            uid = re.search(r"\bid: (\d+)", frame)[1]
            eid = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            stream = "exec_client_message {id:" + uid + " exec_id:" + eid + " shell_stream {"
            if direct:
                data = 'interleaved_output:' + json.dumps(combined, ensure_ascii=False)
                if case == "buffered":
                    append(stream + 'stderr {data:"warning "}}}')
                    append(stream + 'stdout {data:' + json.dumps(text, ensure_ascii=False) + '}}}')
                    append(stream + 'stderr {data:" end"}}}')
                    data = ""
                terminal = "failure {exit_code:23 " if case == "nonzero" else "success {"
                append('exec_client_message {id:' + uid + " exec_id:" + eid +
                       " shell_result {" + terminal + data + location + "}}}")
                continue
            if text:
                append(stream + 'stderr {data:"警告"}}}')
                for part in client({"input": text}):
                    append(stream + "stdout {data:" + json.dumps(part, ensure_ascii=False) + "}}}")
                append(stream + 'stderr {data:"结束"}}}')
            if case not in ("throw", "close"):
                status = {"success": "code:0", "timeout": "aborted:true abort_reason:SHELL_ABORT_REASON_TIMEOUT",
                          "abort": "aborted:true abort_reason:SHELL_ABORT_REASON_USER_ABORT"}.get(case, "code:23")
                append(stream + "exit {" + status + location + "}}}")
            if case == "throw":
                append('exec_client_control_message {throw {id:' + uid + ' error:"lost transport"}}')
            append("exec_client_control_message {stream_close {id:" + uid + "}}")
        if "shell_tool_call_delta {" in frame:
            live.extend(values(frame, "content"))
        if "tool_call_completed {" in frame:
            cards.append(frame)
        if "conversation_checkpoint_update {" in frame:
            turns = values(frame, "turns")
    assert len(mock.calls) == 2 and len(cards) == len(turns) == 1
    assert b"".join(live) == (b"" if case in ("direct", "nonzero", "json") else path.read_bytes())
    seen, saved = tool_history(mock, db)
    assert len(seen) == 1 and bool(saved[0][2]) == (case not in ("success", "direct", "buffered", "json"))
    body = seen[0][1]
    files = values(cards[0], "file_path")
    print(mock.mode, "location", len(files), "model", body[:52], "tail", body[-22:], flush=True)
    if direct:
        if case == "json":
            assert not files and body == combined, (len(body.encode()), len(combined.encode()))
        else:
            assert files == [str(path).encode()]
            assert body.count("TAIL") == 1 and "warning " in body and " end" in body
        assert ("exit code 23" in body) == (case == "nonzero")
        assert values(cards[0], "interleaved_output") == [combined.encode()]
        if case != "buffered":
            assert not values(cards[0], "stdout") and not values(cards[0], "stderr")
            assert combined in body
        result = client({"terminal": "failure" if case == "nonzero" else "success",
                         "value": {"interleavedOutput": combined}})
        assert result["output"] == combined
    elif case in ("close", "throw"):
        assert ("lost transport" if case == "throw" else "closed before") in body
        assert "警告开始" in body and body.endswith("末尾结束")
        assert len(body.encode()) <= 32768 and "[truncated:" in body
        assert values(cards[0], "error") == [body.encode()]
        presentation = client({"terminal": "spawnError", "value": {"error": body}})
        assert presentation["output"] == body and not files
    else:
        if case in ("failure", "silent"):
            assert "23" in body
        if case == "timeout":
            assert "timed out" in body
        if case == "abort":
            assert "aborted" in body
        if text:
            assert files == [str(path).encode()], files
            assert "size_bytes: " + str(path.stat().st_size) in cards[0] and "line_count: 1" in cards[0]
            output, = values(cards[0], "interleaved_output")
            assert output.startswith("警告开始".encode()) and output.endswith("末尾结束".encode())
            assert "[truncated:" in body and "末尾" in body
            presentation = client({"terminal": "success" if case == "success" else "failure",
                                   "value": {"stdout": values(cards[0], "stdout")[0].decode(),
                                             "stderr": values(cards[0], "stderr")[0].decode(),
                                             "interleavedOutput": output.decode(),
                                             "outputLocation": {"filePath": files[0].decode()}}})
            assert presentation["output"] == output.decode()
            assert presentation["outputLocation"]["filePath"] == str(path)
        else:
            assert not files
    mock.restart()
    for frame, _ in frames(port, "resume", codec, ROOT + "action {resume_action {}}}"):
        assert "exec_server_message {" not in frame, "repeated Shell"
        if "conversation_checkpoint_update {" in frame:
            turns = values(frame, "turns")
    assert len(mock.calls) == 3
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        turn = decode(conn, codec, "ConversationTurnStructure", turns[0])
        steps = [decode(conn, codec, "ConversationStep", key) for key in values(turn, "steps")]
        card, = [step for step in steps if "shell_tool_call {" in step]
        for key in ("file_path", "error", "stdout", "stderr", "interleaved_output"):
            assert values(card, key) == values(cards[0], key)
    assert tool_history(mock, db, ("completed", "completed"))[0] == seen
    print(mock.mode, "card, provider and restart matched", flush=True)


if __name__ == "__main__":
    Model.tools = [Model.tools[0], None, None]
    selected = sys.argv[1:] or CASES
    assert set(selected) <= set(CASES)
    run_cases({CHAT: ["chat-" + case for case in selected],
               RESPONSES: ["responses-" + case for case in selected]}, Model, exercise)
