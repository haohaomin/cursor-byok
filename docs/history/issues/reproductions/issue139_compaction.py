"""Observe published ConversationPlan blobs as plan history is compacted and reopened."""
from contextlib import closing
from hashlib import sha256
import json
import re
import sqlite3
from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_notifications import values, decode
from issue296_endings import raw
from issue296_recovery import Model


class Provider(Model):
    def reply_frames(self, reply):
        if "-auto-" in self.server.mode and len(self.server.calls) == 2:
            yield {"type": "error", "code": "context_length_exceeded", "message": "input refused"}
            return
        yield reply

    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    original = "# PLAN_MARKER\nbefore\n"
    create = ("p1", "CreatePlan", dict(name="demo", plan=original, overview="demo", todos=[]))
    other = "# PLAN_MARKER\nreplacement\n"
    auto = "-auto-" in mock.mode
    wire = mock.mode.endswith("wire")
    replacement = ("p2", "CreatePlan", dict(name="other", plan=other, overview="other", todos=[]))
    mock.tools = [create] + [None] * 10
    base = 'run_request {conversation_id:"plan" requested_model {model_id:"test-model"} '

    def run(uid, state="", expected=original):
        if uid == "replace":
            mock.tools[len(mock.calls)] = replacement
        action = ('user_message_action {user_message {text:"' + uid + '" message_id:"' + uid +
                  '" mode:AGENT_MODE_PLAN}}')
        if uid == "summary":
            action = "summarize_action {}"
        checkpoint, received = "", {}
        def observe(frame):
            key, data = raw(frame,"blob_id"), raw(frame,"blob_data")
            assert key == sha256(data).digest()
            assert key not in received
            received[key] = data
        for frame, send in frames(port, uid, codec, base+"action {"+action+"} "+state+"}", observe_set=observe):
            if "interaction_query {" in frame:
                assert uid in ("create","replace")
                assert "create_plan_request_query {" in frame and "PLAN_MARKER" in frame
                num = re.search(r"\bid: (\d+)",frame)
                name = "other" if uid == "replace" else "demo"
                send('interaction_response {id:' + (num[1] if num else "0") +
                     ' create_plan_request_response {result {success {} plan_uri:"file:///workspace/.cursor/plans/' + name + '.md"}}}')
            assert "exec_server_message {" not in frame
            if "conversation_checkpoint_update {" in frame:
                checkpoint = frame.replace("conversation_checkpoint_update","conversation_state",1)
        assert checkpoint
        plans = values(checkpoint,"plan")
        with closing(sqlite3.connect(db.as_uri()+"?mode=ro",uri=True)) as conn:
            text = [values(decode(conn,codec,"ConversationPlan",p),"plan")[0].decode() for p in plans]
        print(mock.mode, uid, "summary",len(values(checkpoint,"summary_archives")), "plan", text,
              "delivered", [p in received for p in plans], "known", len(values(state,"plan")), flush=True)
        assert text == [expected], (uid,text,expected)
        assert (plans[0] in received) == (plans[0] not in values(state,"plan"))
        return checkpoint

    first = run("create")
    if auto:
        summary = first
    else:
        mock.restart()
        next_turn = run("next", first if wire else "")
        summary = run("summary", next_turn if wire else "")
    assert len(values(summary,"summary_archives")) == 1
    mock.restart()
    restored = run("reopen", summary if wire else "")
    second = run("replace", restored, other)
    assert values(second,"plan") != values(restored,"plan")
    mock.restart()
    run("latest", second if wire else "", other)
    rollback = run("back", summary)
    assert values(rollback,"plan") == values(summary,"plan")
    mock.restart()
    run("check")


if __name__ == "__main__":
    cases = [m+"-"+s for m in ("manual","auto") for s in ("wire","local")]
    run_cases({CHAT:["chat-"+x for x in cases], RESPONSES:["responses-"+x for x in cases]},Provider,exercise)
