"""Interrupt the isolated server after the summary commit but before the first blob ACK."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from hashlib import sha256
import json
import re
import sqlite3
import subprocess
import time

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_fork import action
from issue244_notifications import decode, values
from issue296_endings import raw
from issue296_recovery import Model


class Scenario(Model):
    def reply_frames(self, reply):
        if "-auto-" in self.server.mode and len(self.server.calls) == 3:
            yield {"type": "error", "code": "context_length_exceeded", "message": "input refused"}
        else:
            yield reply

    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    path = db.parent / "history.txt"
    original, first = "before\n", "first\n"
    auto = "-auto-" in mock.mode
    case = mock.mode.split("-")[-1]
    path.write_text(original)
    mock.tools = [("edit1", "Write", dict(path=str(path), contents=first))] + [None] * 10
    snapshots = {sha256(v.encode()).digest(): v for v in (original, first)}

    notice = ('action {background_task_completion_action {request_context {} completions {'
              'task_id:"child" subagent_id:"child" tool_call_id:"branch" kind:2 status:1 reason:1 '
              'completed_at_ms:300 title:"Review" detail:"JOB_DONE" record_only:true}}}}')

    def run(uid, user_id, state="", write=False):
        request = ('run_request {conversation_id:"history" requested_model {model_id:"test-model"} '
                   'action {user_message_action {user_message {text:"' + user_id + '" message_id:"' + user_id +
                   '" mode:AGENT_MODE_AGENT}}} ' + state + '}')
        if uid == "callback":
            request = ('run_request {conversation_id:"history" requested_model {model_id:"test-model"} ' +
                       state + notice.replace("record_only:true", "record_only:false"))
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
                for name in ["turns", "root_prompt_messages_json", "initial_content", "content"]:
                    assert set(values(checkpoint, name)) <= set(values(state, name)) | received.keys(), (uid, name)
        return checkpoint, received

    early, _ = run("one", "first", write=True)
    assert len(mock.calls) == 2
    assert early.count("file_states_v2 {") == 1
    request = ('run_request {conversation_id:"history" requested_model {model_id:"test-model"} ' +
               (early if case != "local" else "") + action("summarize", "AUTO_INPUT" if auto else "/summarize"))

    class Stopped(Exception):
        pass

    def rows():
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
            return conn.execute("""SELECT c.checkpoint_id,c.compacted_from_checkpoint_id,length(s.state)
                FROM conversation_checkpoints c LEFT JOIN cursor_checkpoints s USING(checkpoint_id)
                WHERE c.compacted_from_checkpoint_id IS NOT NULL""").fetchall()

    def before_ack(frame):
        if rows():
            print(mock.mode, "before first ACK", rows(), flush=True)
            mock.restart(abrupt=True)
            raise Stopped

    try:
        list(frames(port, "summary", codec, request, observe_set=before_ack))
        raise AssertionError("no commit interrupted")
    except Stopped:
        pass
    print(mock.mode, "reopened", rows(), flush=True)
    assert len(mock.calls) == (4 if auto else 3)
    if case in ("record", "race"):
        record = 'run_request {conversation_id:"history" requested_model {model_id:"test-model"} ' + notice
        if case == "race":
            # Expose the replacement between the notification's first read and its write.
            with closing(sqlite3.connect(db)) as conn, ThreadPoolExecutor(max_workers=1) as pool:
                (dest, source, size), = rows()
                assert size is None
                move = "UPDATE conversations SET current_checkpoint_id=? WHERE conversation_id='history'"
                conn.execute(move, (source,))
                conn.commit()
                conn.execute("BEGIN IMMEDIATE")
                conn.execute(move, (dest,))
                waiting = pool.submit(lambda: [f for f, _ in frames(port, "status", codec, record)])
                time.sleep(0.7)
                assert not waiting.done()
                conn.commit()
                replies = waiting.result(timeout=15)
                print(mock.mode, "after notification", rows(), flush=True)
        else:
            replies = [f for f, _ in frames(port, "status", codec, record)]
        card, = [f for f in replies if "conversation_checkpoint_update {" in f]
        assert "SUBAGENT_RUN_STATUS_SUCCESS" in card and card.count("file_states_v2 {") == 1
        assert values(card, "turns")[:1] == values(early, "turns") and len(values(card, "summary_archives")) == 1
        assert len(mock.calls) == (4 if auto else 3)
    visible = case == "visible"
    state, received = run("callback" if visible else "follow", "inspect", early if case == "wire" else "")
    key = "messages" if mock.endpoint == CHAT else "input"
    history = json.dumps(mock.calls[-1][key])
    print(mock.mode, "review", state.count("file_states_v2 {"), "turns",len(values(state,"turns")),
          "summaries",len(values(state,"summary_archives")), "model", "conversation_summary" in history,
          "edit1" in history, flush=True)
    def check(current, delivered, sent):
        assert current.count("file_states_v2 {") == 1
        file = current.split("file_states_v2 {")[1].split("\n  }")[0]
        assert snapshots[raw(file, "initial_content")] == original
        assert snapshots[raw(file, "content")] == first
        assert values(current, "turns")[:1] == values(early, "turns")
        if case in ("record", "visible", "race"):
            assert 'subagent_id: "child"' in current and "SUBAGENT_RUN_STATUS_SUCCESS" in current
            assert sent.count("JOB_DONE") == int(visible)
        if case == "wire":
            assert not values(current, "summary_archives")
            return
        archive_id, = values(current, "summary_archives")
        assert archive_id in delivered and values(current, "summary") == values(state, "summary")
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
            archive = decode(conn, codec, "ConversationSummaryArchive", archive_id)
            source_id = rows()[0][1]
            source, = conn.execute("SELECT state FROM cursor_checkpoints WHERE checkpoint_id=?",
                                   (source_id,)).fetchone()
            prior = subprocess.check_output([*codec, "--decode=agent.v1.ConversationStateStructure"],
                                            input=source).decode()
            archived = values(archive, "summarized_messages")
            expected = values(early, "root_prompt_messages_json")[1:]
            assert archived == values(prior, "root_prompt_messages_json")[1:]
            assert archived[:len(expected)] == expected
            assert len(archived) == len(expected) + int(auto)
            assert set(values(archive, "summarized_messages")) <= set(delivered)
            summary_id, = values(archive, "summary_message")
            assert summary_id in values(current, "root_prompt_messages_json")
        assert "conversation_summary" in sent and "edit1" not in sent
        if auto:
            assert sent.count("AUTO_INPUT") == 1

    check(state, received, history)
    assert ("edit1" in history) == (case == "wire")
    mock.restart()
    follow, received = run("check", "verify")
    check(follow, received, json.dumps(mock.calls[-1][key]))
    assert len(mock.calls) == (6 if auto else 5)
    assert path.read_text() == first


if __name__ == "__main__":
    modes = [kind + "-" + case for kind in ("manual", "auto")
             for case in ("local", "fresh", "wire", "record", "visible", "race")]
    run_cases({CHAT: ["chat-" + m for m in modes],
               RESPONSES: ["responses-" + m for m in modes]}, Scenario, exercise)
