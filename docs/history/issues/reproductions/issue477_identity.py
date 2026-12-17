"""Check idless subagent input identity with and without a client snapshot."""
from contextlib import closing
from hashlib import sha256
import base64
import json
import sqlite3
from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_notifications import values
from issue296_recovery import Model


class Provider(Model):
    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    mode = mock.mode.split("-")[-1]
    mock.tools = [None]*12
    key = "messages" if mock.endpoint == CHAT else "input"
    def send(uid, text, state="", extra="", selection=""):
        req = ('run_request {conversation_id:"child" subagent_type_name:"generalPurpose" '
               'requested_model {model_id:"test-model"} ' + state + ' action {user_message_action {'
               'user_message {text:' + json.dumps(text) + ' ' + selection + ' mode:AGENT_MODE_AGENT} ' + extra + '}}}')
        saved, before = "", len(mock.calls)
        for frame, _ in frames(port, uid, codec, req):
            if "conversation_checkpoint_update {" in frame:
                saved = frame.replace("conversation_checkpoint_update","conversation_state",1)
        body = mock.calls[-1][key] if len(mock.calls)>before else []
        actual = json.dumps(body)
        with closing(sqlite3.connect(db.as_uri()+"?mode=ro", uri=True)) as conn:
            count, = conn.execute("select count(*) from messages where message_id like 'runtime:%'").fetchone()
        print(mock.mode, uid, "turns", len(values(saved,"turns")), "runtime", count,
              "history", [actual.count(x) for x in ("FIRST_JOB","OTHER_JOB","NEW_HINT","Done")], flush=True)
        assert saved and len(mock.calls) == before + 1
        assert count == (1 if uid == "start" else 2)
        return saved, body

    # A selected image can be retransmitted as a content-addressed reference.
    def image(which, reference=False):
        if mode != "image":
            return ""
        raw = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
        if which == 2:
            raw = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z0cAAAAASUVORK5CYII=")
        def literal(data):
            return '"' + "".join("\\%03o" % b for b in data) + '"'
        encoded = ("blob_id_with_data {blob_id:" + literal(sha256(raw).digest()) + " data:" +
                   literal(raw) + "}") if reference else "data:" + literal(raw)
        return 'selected_context {selected_images {mime_type:"image/png" ' + encoded + '}}'

    initial, first = send("start","FIRST_JOB",selection=image(1))
    mock.restart()
    if mode == "hint":
        text, extra = "FIRST_JOB", 'prepend_user_messages {text:"NEW_HINT"}'
    else:
        text, extra = "OTHER_JOB", ""
    if mode in ("image","repeat"):
        text = "FIRST_JOB"
    prior = initial if mode in ("wire","repeat") else ""
    second, history = send("second", text, prior, extra, image(2))
    mock.restart()
    retried, retry = send("retry", text, prior, extra, image(2, reference=True))
    assert len(values(initial,"turns")) == 1
    assert len(values(second,"turns")) == len(values(retried,"turns")) == 2
    assert history[:len(first)] == first and len(history) > len(first)
    assert history == retry
    assert json.dumps(history).count("Done") == 1


if __name__ == "__main__":
    modes = ["omitted","hint","wire","repeat","image"]
    run_cases({CHAT: ["chat-"+m for m in modes], RESPONSES: ["responses-"+m for m in modes]}, Provider, exercise)
