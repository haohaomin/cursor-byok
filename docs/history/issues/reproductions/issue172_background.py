"""Active-run Shell and Task handoffs from Cursor 3.34.8, using an isolated service."""
from contextlib import closing
import json
import re
import secrets
import sqlite3
import subprocess
from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue172_stop import ROOT, Mock

CASES = ["stop-shell", "stop-task", "plain-shell", "plain-task", "user-shell", "user-task",
         "mismatch-shell", "mismatch-task", "terminal-shell", "terminal-task",
         "failure-shell", "marker-task", "marker-shell", "next-task", "next-shell"]


def exercise(port, codec, mock, db, env):
    _, mode, kind = mock.mode.split("-")
    is_task = kind == "task"
    mark = secrets.token_hex(8)
    msg = ROOT + ('action {user_message_action {user_message {text:"Run and wait" '
                  'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    notify = ('conversation_action {background_' + ("subagent" if is_task else "shell") +
              '_action {tool_call_id:"observe"}}')
    shell = ('shell_result {terminals_folder:"/client/terminals" success {shell_id:73 '
             'background_reason:SHELL_BACKGROUND_REASON_USER_REQUEST interleaved_output:"' + mark + '"}}')
    task = ('task_result {success {is_background:true '
            'background_reason:SUBAGENT_BACKGROUND_REASON_USER_REQUEST}}')
    value = task if is_task else shell
    if mode == "failure":
        value = 'shell_result {failure {exit_code:17 interleaved_output:"' + mark + '"}}'
    def resolution(uid, data):
        return 'resolutions {tool_call_id:"' + uid + '" ' + data + '}'
    replies = [resolution("foreign", value), resolution("observe", shell if is_task else task)]
    if mode not in ("mismatch", "marker"):
        replies += [resolution("observe", value)] * 2
    results = 'interrupted_pending_tool_call_resolutions {' + ' '.join(replies) + '}'
    if mode == "marker":
        results = ""
    end = ("conversation_action {cancel_action {" + results + "}}"
           if mode != "user" else
           'conversation_action {user_message_action {user_message {message_id:"second" '
           'text:"Continue here" mode:AGENT_MODE_AGENT} ' + results + "}}")
    aborts, sent, ended = [], 0, 0
    staged = None
    deferred = None
    for frame, append in frames(port, mock.mode, codec, msg, None if mode == "user" else "run was cancelled"):
        if "conversation_checkpoint_update {" in frame and "pending_tool_calls:" in frame:
            staged = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
            if deferred:
                append(*deferred)
                deferred = None
        if "exec_server_message {" in frame:
            sent += 1
            assert sent == 1, frame[:160]
            uid = re.search(r"\bid: (\d+)", frame)[1]
            eid = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            prefix = "exec_client_message {id:" + uid + " exec_id:" + eid
            messages = [] if mode in ("plain", "failure") else [notify, notify]
            if mode == "terminal":
                if is_task:
                    messages.append(prefix + ' subagent_result {success {agent_id:"real" final_message:"ACTUAL"}}}')
                else:
                    messages += [prefix + ' shell_stream {stdout {data:"ACTUAL"}}}',
                                 prefix + ' shell_stream {exit {code:0}}}']
            if mode == "next" and not staged:
                deferred = [*messages, end]
            else:
                append(*messages, end)
        if "exec_server_control_message {" in frame and "abort {" in frame:
            aborts.append(frame)
        ended += "turn_ended {" in frame
    unknown = mode in ("marker", "mismatch")
    assert sent == 1
    assert len(mock.calls) == (2 if mode == "user" else 1)
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        [(body, failed)] = conn.execute("SELECT result_content,result_is_error FROM tool_round_calls")
        print(mock.mode, "error", failed, "aborts", len(aborts), body[:145], flush=True)
        assert bool(failed) == (unknown or mode == "failure")
        if not unknown:
            assert not aborts
            [(blob,)] = conn.execute("SELECT tool_call FROM cursor_tool_completions")
            typed = subprocess.check_output([*codec, "--decode=agent.v1.ToolCall"], input=blob).decode()
            assert 'tool_call_id: "observe"' in typed
            if mode == "terminal":
                assert "ACTUAL" in body and mark not in body and "background" not in body.lower()
            elif is_task:
                assert "background" in body.lower() and "Subagent ID:" not in body and "agent_id:" not in typed
                assert "is_background: true" in typed and "SUBAGENT_BACKGROUND_REASON_USER_REQUEST" in typed
            elif mode == "failure":
                assert mark in body and "exit code 17" in body
            else:
                assert body.count(mark) == 1 and "output_file_path=/client/terminals/73.txt" in body
                assert "shell_id=73" in body and "is_background: true" in typed
    if mode != "user":
        mock.restart()
        request = ROOT + "action {resume_action {}}}"
        if mode == "next":
            assert staged and not deferred
            request = ROOT + staged + ('action {user_message_action {user_message {message_id:"second" '
                                       'text:"Continue here" mode:AGENT_MODE_AGENT} ' + results + "}}}")
        for frame, _ in frames(port, "resume", codec, request):
            assert "exec_server_message {" not in frame
            ended += "turn_ended {" in frame
    assert len(mock.calls) == 2 and ended >= 1
    last = mock.calls[-1]["messages" if mock.endpoint == CHAT else "input"]
    outputs = [m.get("content", m.get("output")) for m in last
               if m.get("tool_call_id") == "observe" or
               (m.get("call_id") == "observe" and m.get("type") == "function_call_output")]
    assert outputs == [body], outputs
    if mode in ("user", "next"):
        assert json.dumps(last).count("Continue here") == 1
    print(mock.mode, "passed", flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat-" + case for case in CASES],
               RESPONSES: ["responses-" + case for case in CASES]}, Mock, exercise)
