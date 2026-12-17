"""Resend the pre-recovery batch after a Resume added its own context snapshot."""
from contextlib import closing
import json
import re
import sqlite3

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases
from issue172_stop import ROOT
from pr493_run import direct_frames


def transport(port, phase, codec, request, mode):
    if "-child-" in mode:
        direct = ("direct-first" in mode) == (phase in ("first", "retry-1"))
        if direct:
            return direct_frames(port, phase, codec, request, True)
    return frames(port, phase, codec, request)


class Provider(ToolModel):
    @property
    def tools(self):
        if self.server.mode.endswith("shell"):
            call = ("job", "Shell", {"command": "printf sample", "block_until_ms": 10000})
        else:
            call = ("job", "Read", {"path": "/client/result.txt"})
        return [call, None, None, None]

    def log_message(self, *_):
        pass


def interrupt(port, codec, mock, root):
    identity = '' if "-child-" in mock.mode else 'message_id:"start" '
    original = root + ('action {user_message_action {user_message {text:"Check" '
                       + identity + 'mode:AGENT_MODE_AGENT}}}}')
    staged = None
    sent = False
    with closing(transport(port, "first", codec, original, mock.mode)) as stream:
        for frame, _ in stream:
            if "conversation_checkpoint_update {" in frame and "pending_tool_calls:" in frame:
                staged = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
            if "exec_server_message {" in frame:
                sent = True
            if staged and sent:
                break
    assert sent and staged and len(mock.calls) == 1
    mock.restart()
    return staged


def exercise(port, codec, mock, db, env):
    child = "-child-" in mock.mode
    root = ROOT + ('subagent_type_name:"generalPurpose" ' if child else '')
    staged = interrupt(port, codec, mock, root)
    oldest = staged
    if "twice" in mock.mode:
        request = root + staged + 'action {resume_action {request_context {hooks_additional_context:"SNAPSHOT_A"}}}}'
        with closing(transport(port, "mid-recovery", codec, request, mock.mode)) as stream:
            for frame, _ in stream:
                assert "exec_server_message {" not in frame
                if "conversation_checkpoint_update {" in frame:
                    assert "pending_tool_calls:" in frame, "lost pending call before dispatch"
                    staged = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
                    break
            else:
                raise AssertionError("missing checkpoint")
        mock.restart()
    executions = 0
    key = "messages" if mock.endpoint == CHAT else "input"
    for index, marker in enumerate(["SNAPSHOT_A", None, "SNAPSHOT_B"]):
        if "oldest" in mock.mode and index > 0:
            staged = oldest
        context = 'request_context {hooks_additional_context:"' + marker + '"}' if marker else ""
        request = root + staged + 'action {resume_action {' + context + '}}}'
        for frame, append in transport(port, f"retry-{index}", codec, request, mock.mode):
            if "exec_server_message {" not in frame:
                continue
            assert index == 0 and executions == 0, (mock.mode, "duplicate execution", index)
            executions += 1
            uid = re.search(r"\bid: (\d+)", frame)[1]
            eid = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            prefix = "exec_client_message {id:" + uid + " exec_id:" + eid
            if mock.mode.endswith("shell"):
                assert "shell_stream_args {" in frame
                append(prefix + ' shell_stream {stdout {data:"RESULT_ONCE"}}}',
                       prefix + ' shell_stream {exit {code:0}}}',
                       'exec_client_control_message {stream_close {id:' + uid + '}}')
            else:
                assert "read_args {" in frame
                append(prefix + ' read_result {success {path:"/client/result.txt" '
                       'file_size:11 content:"RESULT_ONCE"}}}')
        assert executions == 1 and len(mock.calls) == index + 2
        last = mock.calls[-1][key]
        prior = mock.calls[-2][key]
        assert last[:len(prior)] == prior
        history = json.dumps(last)
        if child:
            assert "inside a Task subagent" in json.dumps(prior)
            assert mock.calls[0].get("instructions") == mock.calls[-1].get("instructions")
        assert history.count("SNAPSHOT_A") == history.count("RESULT_ONCE") == 1
        assert history.count("SNAPSHOT_B") == (index == 2)
        mock.restart()
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        rows = conn.execute("SELECT status,result_content,result_is_error FROM tool_round_calls "
                            "WHERE call_id='job' AND status='completed'").fetchall()
        assert len(rows) == 1 and "RESULT_ONCE" in rows[0][1] and rows[0][2] == 0, rows
    print(mock.mode, "one result across three resumes", flush=True)


if __name__ == "__main__":
    modes = ["twice-oldest-shell", "twice-oldest-read", "twice-shell", "twice-read", "shell", "read"]
    modes.extend("child-" + order + "-" + case
                 for order in ("direct-first", "split-first")
                 for case in ("read", "shell", "twice-oldest-read", "twice-oldest-shell"))
    run_cases({CHAT: ["chat-" + case for case in modes],
               RESPONSES: ["responses-" + case for case in modes]}, Provider, exercise)
