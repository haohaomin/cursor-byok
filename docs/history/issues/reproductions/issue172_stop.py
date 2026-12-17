"""Stop in the ordered batch containing a tool reply, restart, then resume #172."""
from contextlib import closing
import json
import re
import secrets
import sqlite3
import subprocess

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases, tool_history
from issue244_notifications import values, decode

CASES = ["read", "status", "pending", "transcript", "late", "task", "shell"]
ROOT = 'run_request {conversation_id:"received" requested_model {model_id:"test-model"} '
STOP = "conversation_action {cancel_action {}}"


class Mock(ToolModel):
    @property
    def tools(self):
        case = self.server.mode.split("-")[-1]
        if case == "task":
            return [("observe", "Task", {"description": "Review", "prompt": "Inspect the fixture",
                                         "subagent_type": "generalPurpose"})]
        if case == "shell":
            return [("observe", "Shell", {"command": "printf sample", "block_until_ms": 10000})]
        if case in ("read", "late"):
            return [("observe", "Read", {"path": "/client/result.txt"})]
        return [("observe", "Await", {"task_id": "child", "block_until_ms": 0})]


def exercise(port, codec, mock, db, env):
    case = mock.mode.split("-")[-1]
    request = ROOT + ('action {user_message_action {user_message {text:"Read and wait" '
                      'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    token = secrets.token_hex(12)
    path = "/client/" + token + ".jsonl"
    cards, aborts = [], []
    for frame, append in frames(port, mock.mode, codec, request, "run was cancelled"):
        if "exec_server_message {" in frame:
            uid = re.search(r"\bid: (\d+)", frame)[1]
            eid = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            prefix = "exec_client_message {id:" + uid + " exec_id:" + eid
            if case == "task":
                assert "subagent_args {" in frame
                append(prefix + ' subagent_result {success {agent_id:"child" final_message:"' +
                       token + '"}}}', STOP)
            elif case == "shell":
                assert "shell_stream_args {" in frame
                append(prefix + ' shell_stream {stdout {data:"' + token + '"}}}',
                       prefix + ' shell_stream {exit {code:0}}}',
                       'exec_client_control_message {stream_close {id:' + uid + '}}', STOP)
            elif "subagent_await_args {" in frame:
                status = (prefix + ' subagent_await_result {complete {agent_id:"child" '
                          'transcript_path:"' + path + '"}}}')
                if case == "status":
                    append(status, STOP)
                else:
                    append(status)
            else:
                assert "read_args {" in frame
                target = "/client/result.txt" if case in ("read", "late") else path
                assert target in frame
                reply = (prefix + ' read_result {success {path:"' + target +
                         '" file_size:24 content:"' + token + '"}}}')
                if case in ("pending", "late"):
                    append(STOP, reply)
                else:
                    append(reply, STOP)
        if "exec_server_control_message {" in frame and "abort {" in frame:
            aborts.append(frame)
        if "tool_call_completed {" in frame:
            cards.append(frame)
    assert len(mock.calls) == len(cards) == 1
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        [(body, failed)] = conn.execute("SELECT result_content,result_is_error FROM tool_round_calls")
        print(mock.mode, "stored error", failed, "aborts", len(aborts), "result", body[:90], flush=True)
        assert bool(failed) == (case == "late")
        assert (token in body) == (case != "late")
        if case in ("status", "pending", "transcript"):
            data = json.loads(body)
            assert data["status"] == "completed" and data["output_file_path"] == path
            assert data["output_length"] == (24 if case == "transcript" else 0)
        if case in ("pending", "late"):
            assert len(aborts) == 1
        if case != "late":
            [(blob,)] = conn.execute("SELECT tool_call FROM cursor_tool_completions")
            typed = subprocess.check_output([*codec, "--decode=agent.v1.ToolCall"], input=blob).decode()
            assert re.findall(r'^tool_call_id: "([^"]+)"$', typed, re.M) == ["observe"], typed
            # ShellArgs repeats the tool ID inside the native card.
            ids = values(typed, "tool_call_id")
            assert ids == [b"observe"] * (2 if case == "shell" else 1), ids
    mock.restart()
    turns = []
    for frame, _ in frames(port, "resume", codec, ROOT + "action {resume_action {}}}"):
        assert "exec_server_message {" not in frame, "repeated execution"
        if "conversation_checkpoint_update {" in frame:
            turns = values(frame, "turns")
    assert len(mock.calls) == 2 and len(turns) == 1
    seen, _ = tool_history(mock, db, ("cancelled", "completed"))
    assert seen == [("observe", body)]
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        turn = decode(conn, codec, "ConversationTurnStructure", turns[0])
        steps = [decode(conn, codec, "ConversationStep", ref) for ref in values(turn, "steps")]
        assert sum(b"observe" in values(step, "tool_call_id") for step in steps) == 1
        assert any('text: "Done"' in step for step in steps)
    print(mock.mode, "resume passed", flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat-" + case for case in CASES],
               RESPONSES: ["responses-" + case for case in CASES]}, Mock, exercise)
