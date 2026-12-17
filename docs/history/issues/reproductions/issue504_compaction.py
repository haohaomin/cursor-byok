"""Resume the first staged Write after compaction, another Write and two restarts."""
from contextlib import closing
from hashlib import sha256
import json
import re
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_notifications import decode, values
from issue296_endings import raw
from issue296_recovery import Model


class Compact(Model):
    def reply_frames(self, reply):
        step = len(self.server.calls)
        twice = self.server.mode.endswith("twice")
        if step == 2 or (twice and step == 6):
            yield {"type": "error", "code": "context_length_exceeded", "message": "input refused"}
            return
        if step == 3 or (twice and step == 7):
            digest = "DIGEST_ONE" if step == 3 else "DIGEST_TWO"
            if self.path == CHAT:
                reply["choices"][0]["delta"]["content"] = digest
            else:
                reply["response"]["output"][0]["content"][0]["text"] = digest
        yield reply

    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    path = db.parent / "history.txt"
    original, first, last = "before\n", "first\n", "last\n"
    path.write_text(original)
    mock.tools = [("edit1", "Write", dict(path=str(path), contents=first)), None, None,
                  ("edit2", "Write", dict(path=str(path), contents=last))] + [None] * 8
    snapshots = {sha256(v.encode()).digest(): v for v in (original, first, last)}
    case = mock.mode.split("-")[-1]
    pending, actions = {}, []

    def run(uid, user_id="", state="", write=False):
        action = ('user_message_action {user_message {text:"' + user_id + '" message_id:"' +
                  user_id + '" mode:AGENT_MODE_AGENT}}' if user_id else "resume_action {}")
        request = ('run_request {conversation_id:"history" requested_model {model_id:"test-model"} ' +
                   'action {' + action + '} ' + state + '}')
        checkpoint = ""
        received = {}

        def observe(frame):
            digest, data = raw(frame, "blob_id"), raw(frame, "blob_data")
            assert digest == sha256(data).digest() and digest not in received
            received[digest] = data

        for frame, append in frames(port, uid, codec, request, observe_set=observe):
            if "exec_server_message {" in frame:
                assert write and raw(frame, "path").decode() == str(path)
                number = re.search(r"\bid: (\d+)", frame)
                exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
                actions.append((raw(frame, "exec_id").decode(), "read" if "read_args {" in frame else "write"))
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
                if "pending_tool_calls:" in checkpoint:
                    for name in ("edit1", "edit2"):
                        if name in checkpoint:
                            pending.setdefault(name, checkpoint)
        assert checkpoint and "pending_tool_calls:" not in checkpoint
        names = ("root_prompt_messages_json", "turns", "initial_content", "content", "summary",
                 "summary_archive", "summary_archives")
        known = set(received)
        for name in names:
            known.update(values(state, name))
        for name in names:
            assert set(values(checkpoint, name)) <= known, (uid, name)
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
            for archive_id in values(checkpoint, "summary_archives"):
                if archive_id in values(state, "summary_archives"):
                    continue
                archive = decode(conn, codec, "ConversationSummaryArchive", archive_id)
                for name in ("summary_message", "summarized_messages"):
                    assert set(values(archive, name)) <= known, (uid, name)
        key = "messages" if mock.endpoint == CHAT else "input"
        body = mock.calls[-1][key]
        ids = [m.get("call_id", m.get("tool_call_id")) for m in body
               if m.get("type") == "function_call_output" or m.get("role") == "tool"]
        assert checkpoint.count("file_states_v2 {") == 1
        file = checkpoint.split("file_states_v2 {")[1].split("\n  }")[0]
        assert snapshots[raw(file, "initial_content")] == original
        after = snapshots[raw(file, "content")]
        print(mock.mode, uid, "history", ids, "review", repr(after),
              "turns", len(values(checkpoint, "turns")), flush=True)
        return checkpoint, after, json.dumps(body)

    initial = run("one", "GOAL_1", write=True)
    assert len(mock.calls) == 5 and initial[1] == last
    assert actions == [("edit1", "read"), ("edit1", "write"), ("edit2", "read"), ("edit2", "write")]
    assert len(pending) == 2
    mock.restart()
    if case in ("wire", "twice"):
        initial = run("another-resume", state=initial[0])
    if case in ("new", "local"):
        run("other", "LATER_USER", initial[0] if case == "new" else "")
    replay = run("retry", state=pending["edit1"])
    mock.restart()
    follow = run("check", "GOAL_2")
    for state, after, history in (replay, follow):
        assert "LATER_USER" not in history
        if case in ("new", "local"):
            assert after == first and not values(state, "summary_archives")
            assert "edit1" in history and "edit2" not in history
        else:
            assert after == last
            assert values(state, "summary_archives") == values(initial[0], "summary_archives")
            assert "edit1" not in history
            if case == "twice":
                assert len(values(state, "summary_archives")) == 2
                assert "DIGEST_TWO" in history and "DIGEST_ONE" not in history
            else:
                assert "DIGEST_ONE" in history and "edit2" in history
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        rows = conn.execute("SELECT call_id,result_is_error FROM tool_round_calls ORDER BY rowid").fetchall()
        assert rows == [("edit1", 0), ("edit2", 0)]
    assert path.read_text() == last


if __name__ == "__main__":
    cases = ["twice", "direct", "wire", "new", "local"]
    run_cases({CHAT: ["chat-" + case for case in cases],
               RESPONSES: ["responses-" + case for case in cases]}, Compact, exercise)
