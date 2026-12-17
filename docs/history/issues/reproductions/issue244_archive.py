"""Deliver an old background completion to a compacted conversation and a sibling."""
from contextlib import closing
from hashlib import sha256
import json
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_branch import quoted
from issue244_fork import PARENT, action
from issue244_notifications import decode, values
from issue296_endings import raw
from issue296_recovery import Model


class Replies(Model):
    def reply_frames(self, reply):
        step = len(self.server.calls)
        if step == 3 and "-auto-" in self.server.mode:
            yield {"type": "error", "code": "context_length_exceeded", "message": "input refused"}
            return
        if self.path == CHAT:
            reply["choices"][0]["delta"]["content"] = f"REPLY_{step}"
        else:
            reply["response"]["output"][0]["content"][0]["text"] = f"REPLY_{step}"
        yield reply

    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    _, kind, case = mock.mode.split("-")
    auto = kind == "auto"
    mock.tools = [None] * 12

    def send(uid, body):
        state, users, ended = "", 0, 0
        delivered = {}

        def observe(frame):
            key, data = raw(frame, "blob_id"), raw(frame, "blob_data")
            assert key == sha256(data).digest() and key not in delivered
            delivered[key] = data

        for frame, _ in frames(port, uid, codec, PARENT + body, observe_set=observe):
            assert "exec_server_message {" not in frame
            if "conversation_checkpoint_update {" in frame:
                state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
            users += "user_message_appended {" in frame
            ended += "turn_ended {" in frame
        assert ended == 1
        return state, users, delivered

    seed, _, _ = send("seed", action("seed", "BEFORE_SUMMARY"))
    second, _, _ = send("second", action("second", "MORE_BEFORE"))
    wire = second if case == "wired" else ""
    summary, _, sent = send("summary", wire + action("summary", "NEXT_BEFORE_AUTO" if auto else "/summarize"))
    archive_id, = values(summary, "summary_archives")
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        archive = decode(conn, codec, "ConversationSummaryArchive", archive_id)
        archived = values(archive, "summarized_messages")
        roots = values(second, "root_prompt_messages_json")[1:]
        print(mock.mode, "previous", len(roots), "archived", len(archived), flush=True)
        assert archived[:len(roots)] == roots and roots
        assert set(archived) <= set(sent) | set(values(wire, "root_prompt_messages_json"))
    last, _, _ = send("last", action("last", "AFTER_SUMMARY"))
    assert values(last, "summary_archives") == [archive_id]
    assert len(mock.calls) == (6 if auto else 4)
    mock.restart()
    old = seed if case == "prefix" else second
    if case in ("sibling", "same", "reencoded"):
        keys = values(second, "root_prompt_messages_json")
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
            original = [conn.execute("SELECT data FROM blobs WHERE blob_id=?", (key,)).fetchone()[0]
                        for key in keys]
        blobs = [blob.replace(b":cursor:user:seed:", b":cursor:user:sibling:") for blob in original]
        if case == "reencoded":
            blobs = [json.dumps(json.loads(b), indent=1).encode() for b in original]
        if case == "sibling":
            blobs = [blob.replace(b"BEFORE_SUMMARY", b"OTHER_BRANCH") for blob in blobs]
        assert original != blobs
        keys = [sha256(blob).digest() for blob in blobs]
        old = "".join(f"pre_fetched_blobs {{id:{quoted(k)} value:{quoted(b)}}}"
                      for k, b in zip(keys, blobs))
        old += "conversation_state {" + "".join("root_prompt_messages_json:" + quoted(k) for k in keys) + "}"
    done = old + ('action {background_task_completion_action {request_context {} completions {'
                  'task_id:"child" subagent_id:"child" tool_call_id:"task" kind:2 status:1 reason:1 '
                  'completed_at_ms:300 title:"COMPLETE_575" detail:"WORKER_DONE"}}}}')
    result, users, sent = send("callback", done)
    assert users == 1 and len(mock.calls) == (7 if auto else 5)
    key = "messages" if mock.endpoint == CHAT else "input"
    history = json.dumps(mock.calls[-1][key])
    print(mock.mode, "summaries", len(values(result, "summary_archives")), "content",
          [s for s in ("BEFORE_SUMMARY", "MORE_BEFORE", "REPLY_3", "AFTER_SUMMARY", "REPLY_4",
                       "OTHER_BRANCH", "WORKER_DONE") if s in history], flush=True)
    assert history.count("WORKER_DONE") == 1
    if case in ("sibling", "same"):
        assert ("OTHER_BRANCH" if case == "sibling" else "BEFORE_SUMMARY") in history
        assert "AFTER_SUMMARY" not in history
        assert values(result, "root_prompt_messages_json")[1:len(keys)] == keys[1:]
        assert not values(result, "summary_archives")
    else:
        assert "BEFORE_SUMMARY" not in history and "MORE_BEFORE" not in history
        assert all(history.count(s) == 1 for s in ("AFTER_SUMMARY", "REPLY_4" if auto else "REPLY_3",
                                                 "REPLY_6" if auto else "REPLY_4"))
        assert values(result, "summary_archives") == [archive_id]
        assert archive_id in sent and set(archived) <= set(sent) | set(values(old, "root_prompt_messages_json"))
    mock.restart()
    _, users, _ = send("duplicate", done)
    assert users == 0 and len(mock.calls) == (7 if auto else 5)


if __name__ == "__main__":
    modes = [kind + "-" + case for kind in ("manual", "auto") for case in ("local", "prefix", "wired", "sibling", "same", "reencoded")]
    run_cases({CHAT: ["chat-" + m for m in modes],
               RESPONSES: ["responses-" + m for m in modes]}, Replies, exercise)
