"""Compare explicit rollback, summary and retry across three service restarts."""
from hashlib import sha256
import json
import re

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_notifications import values
from issue296_endings import raw
from issue296_recovery import Model


class Provider(Model):
    def log_message(self, *_):
        pass

    def reply_frames(self, reply):
        if len(self.server.calls) == 5:
            if self.path == CHAT:
                reply["choices"][0]["delta"]["content"] = "EDIT_SUMMARY"
            else:
                reply["response"]["output"][0]["content"][0]["text"] = "EDIT_SUMMARY"
        yield reply


def exercise(port, codec, mock, db, env):
    path = db.parent / "history.txt"
    original, first, last = "before\n", "first\n", "last\n"
    case = mock.mode.split("-")[-1]
    path.write_text(original)
    mock.tools = [("edit1", "Write", dict(path=str(path), contents=first)), None,
                  ("edit2", "Write", dict(path=str(path), contents=last)), None]
    mock.tools.extend([None] * 4)
    snapshots = {sha256(v.encode()).digest(): v for v in (original, first, last)}

    def run(uid, user_id, state="", write=False):
        request = ('run_request {conversation_id:"history" requested_model {model_id:"test-model"} '
                   'action {user_message_action {user_message {text:"' + user_id + '" message_id:"' + user_id +
                   '" mode:AGENT_MODE_AGENT}}} ' + state + '}')
        if uid == "summarize":
            request = ('run_request {conversation_id:"history" requested_model {model_id:"test-model"} '
                       'action {summarize_action {}} ' + state + '}')
        checkpoint = ""
        received = {}

        def observe(frame):
            digest, data = raw(frame, "blob_id"), raw(frame, "blob_data")
            assert digest == sha256(data).digest() and digest not in received
            received[digest] = data

        count = len(mock.calls)
        for frame, append in frames(port, uid, codec, request, observe_set=observe):
            if "exec_server_message {" in frame:
                assert write and raw(frame, "path").decode() == str(path)
                number = re.search(r"\bid: (\d+)", frame)
                exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
                if "read_args {" in frame:
                    result = "read_result {success {content:" + json.dumps(path.read_text())
                else:
                    assert "write_args {" in frame
                    path.write_bytes(raw(frame, "file_text"))
                    result = "write_result {success {file_content_after_write:" + json.dumps(path.read_text())
                append("exec_client_message {id:" + (number[1] if number else "0") +
                       " exec_id:" + exec_id + " " + result + " path:" + json.dumps(str(path)) + "}}}")
            if "conversation_checkpoint_update {" in frame:
                checkpoint = frame.replace("conversation_checkpoint_update {", "conversation_state {", 1)
                names = ["turns", "root_prompt_messages_json", "initial_content", "content",
                         "summary", "summary_archive", "summary_archives"]
                known = set(received)
                for name in names:
                    known.update(values(state, name))
                for name in names:
                    assert set(values(checkpoint, name)) <= known, (uid, name)
        key = "messages" if mock.endpoint == CHAT else "input"
        body = mock.calls[-1][key]
        ids = [m.get("call_id", m.get("tool_call_id")) for m in body
               if m.get("type") == "function_call_output" or m.get("role") == "tool"]
        assert checkpoint.count("file_states_v2 {") == 1
        file = checkpoint.split("file_states_v2 {")[1].split("\n  }")[0]
        assert snapshots[raw(file, "initial_content")] == original
        after = snapshots[raw(file, "content")]
        print(mock.mode, uid, "history", ids, "review", repr(after),
              "turns", len(values(checkpoint, "turns")), "archives", len(values(checkpoint,"summary_archives")), "digest", "EDIT_SUMMARY" in json.dumps(body), flush=True)
        assert len(mock.calls) - count == (2 if write else 1)
        assert after == path.read_text()
        if uid != "summarize":
            digest = "EDIT_SUMMARY" in json.dumps(body)
            assert digest == bool(values(checkpoint,"summary_archives"))
            assert ids == ([] if digest else {first: ["edit1"], last: ["edit1", "edit2"]}[after])
        return checkpoint, body

    early, _ = run("one", "first", write=True)
    late, _ = run("two", "second", early, True)
    compact, _ = run("summarize", "", late)
    assert len(values(compact, "summary_archives")) == 1
    mock.restart()
    if case in ("older", "local", "same"):
        base, other = compact, (late if case == "same" else early)
    elif case == "reverse":
        base, other = late, compact
    else:
        base, other = early, compact if case == "newer" else ""
        path.write_text(first)
    initial = "" if case == "local" else base
    original_reply, prompt = run("branch", "retry", initial)
    mock.restart()
    retried, retry_prompt = run("resend", "retry", other)
    assert values(retried, "summary_archives") == values(original_reply, "summary_archives") == values(base, "summary_archives")
    assert retry_prompt == prompt
    assert values(retried, "turns")[:-1] == values(base, "turns")
    assert len(values(retried, "turns")) == len(values(original_reply, "turns"))
    mock.restart()
    current, history = run("reopen", "check")
    assert values(current, "turns")[:-1] == values(retried, "turns")
    assert history[:len(prompt)] == prompt
    assert len(mock.calls) == 8
    print(mock.mode, "matched history, turns and Review after 3 restarts", flush=True)


if __name__ == "__main__":
    cases = ["newer", "older", "local", "same", "reverse", "omitted"]
    run_cases({CHAT: ["chat-" + m for m in cases],
               RESPONSES: ["responses-" + m for m in cases]}, Provider, exercise)
