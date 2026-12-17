"""Exercise #444 and #214 without teaching the mock model its missing TodoWrite ID."""
from contextlib import closing
import json
import re
import secrets
import sqlite3
from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_notifications import values, decode
from issue296_recovery import Model


def history(call):
    return call.get("messages", call.get("input"))


def todo_ids(call):
    return set(re.findall(r"item-[0-9a-f]{16}", json.dumps(history(call))))


class Provider(Model):
    def log_message(self, *_):
        pass

    @property
    def tools(self):
        # A status-only update is possible only if this request actually contains the ID.
        calls = self.server.calls
        if self.server.plan == "update":
            ids = todo_ids(calls[-1])
            if len(ids) == 1:
                self.server.plan = "stop"
                edit = dict(merge=True, todos=[dict(id=ids.pop(), status="completed")])
                self.server.tools[len(calls)-1] = ("update", "TodoWrite", edit)
        return self.server.tools

    def reply_frames(self, reply):
        mode = self.server.mode.split("-")[-1]
        if mode.startswith("auto") and len(self.server.calls) == 2:
            self.server.plan = "summary"
            yield {"type": "error", "code": "context_length_exceeded", "message": "input refused"}
            return
        if self.server.plan == "summary":
            if self.path == CHAT:
                reply["choices"][0]["delta"]["content"] = "DIGEST_ONLY"
            else:
                reply["response"]["output"][0]["content"][0]["text"] = "DIGEST_ONLY"
            self.server.plan = "update" if mode == "auto" else "stop"
        yield reply


def exercise(port, codec, mock, db, env):
    mode = mock.mode.split("-")[-1]
    uid = "item-" + secrets.token_hex(8)
    create = dict(merge=False, todos=[
        dict(id="prior", content="Prior task", status="completed"),
        dict(id=uid, content="Inspect widgets", status="pending", dependencies=["prior"])])
    mock.tools = [("create", "TodoWrite", create)] + [None] * 12
    mock.plan = "stop"
    state = ""
    cards = []

    def run(key, text="", prev=""):
        nonlocal state
        action = ('user_message_action {user_message {text:"' + text + '" message_id:"' + key +
                  '" mode:AGENT_MODE_AGENT}}') if text else "resume_action {}"
        req = ('run_request {conversation_id:"todos" requested_model {model_id:"test-model"} '
               'action {' + action + '} ' + prev + '}')
        for frame,_ in frames(port, key, codec, req):
            assert "exec_server_message {" not in frame
            if "update_todos_tool_call {" in frame and "result {" in frame:
                assert "success {" in frame
                cards.append(re.findall(r"status: TODO_STATUS_(\w+)", frame.split("result {", 1)[1]))
            if "conversation_checkpoint_update {" in frame:
                state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
        assert state

    run("initial", "Finish the checklist")
    if mode.startswith("manual"):
        mock.plan = "summary"
        run("compact", "/summarize", state)
    if mode != "auto":
        mock.restart()
        mock.plan = "update"
        run("continue", prev=state if mode.endswith("Wire") else "")
    mock.restart()
    run("check")
    with closing(sqlite3.connect(db.as_uri()+"?mode=ro", uri=True)) as conn:
        todos = [decode(conn,codec,"TodoItem",key) for key in values(state,"todos")]
        results = conn.execute("SELECT call_id,result_is_error FROM tool_round_calls ORDER BY rowid").fetchall()
    after = [history(call) for call in mock.calls if "DIGEST_ONLY" in json.dumps(history(call))]
    print(mock.mode, results, cards, "IDs after summary", [uid in json.dumps(h) for h in after],
          "archives",len(values(state,"summary_archives")),flush=True)
    assert len(todos) == 2 and "Inspect widgets" in todos[1] and 'dependencies: "prior"' in todos[1]
    assert len(values(state, "summary_archives")) == 1
    assert after and uid in json.dumps(after[0]) and "Inspect widgets" in json.dumps(after[0])
    assert all(b[:len(a)] == a for a,b in zip(after,after[1:]))
    assert results == [("create",0),("update",0)]
    assert all("TODO_STATUS_COMPLETED" in t for t in todos)
    assert cards == [["COMPLETED","PENDING"],["COMPLETED","COMPLETED"]]


if __name__ == "__main__":
    cases = ["auto","autoWire","autoLocal","manualWire","manualLocal"]
    run_cases({CHAT:["chat-"+m for m in cases], RESPONSES:["responses-"+m for m in cases]},Provider,exercise)
