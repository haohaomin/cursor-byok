"""Reconcile redelivery across compactions, fresh turns and explicit branch changes."""
import json
from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_notifications import values
from issue244_live_role import Provider
from issue337_replay import action, USER, TEXT, read


class Compact(Provider):
    def reply_frames(self, reply):
        if "-auto-" in self.server.mode and len(self.server.calls) == 3:
            yield {"type":"error","code":"context_length_exceeded","message":"input refused"}
        else:
            yield reply


def exercise(port, codec, mock, db, env):
    _, style, kind, retry, branch = mock.mode.split("-")
    base = 'run_request {conversation_id:"replay" requested_model {model_id:"test-model"} '
    side = branch == "side"
    mock.tools = [None] * 12
    mock.tools[int(side)] = ("before", "Read", {"path":"/client/before"})

    def invoke(uid, request, entry=""):
        events, appended, state, aborted = [], [], "", False
        if uid == "after":
            mock.tools[len(mock.calls)] = ("after","Read",{"path":"/client/after"})
        waiting = expected = None
        for frame, send in frames(port,uid,codec,base+request+"}"):
            if "exec_server_message {" in frame:
                msg, expected = action(entry,uid,USER+(":new" if branch == "fresh" and uid == "after" else ""))
                if uid == "after" and branch == "seed":
                    msg, expected = action(entry,uid,"seed")
                answer = read(frame,uid)
                if uid == "before" or branch in ("fresh", "side"):
                    send(answer,msg)
                else:
                    waiting = answer
                    send(msg,msg)
            if "exec_server_control_message {" in frame:
                aborted = True
            if "user_message_appended {" in frame:
                appended.extend(values(frame,"message_id"))
            if "context_injection_state {" in frame:
                assert values(frame,"injection_id") == [expected.encode()]
                events.append(next(x for x in ("queued","delivered","rejected","cancelled") if x+" {" in frame))
                if waiting:
                    send(waiting)
                    waiting = None
            if "conversation_checkpoint_update {" in frame:
                state = frame.replace("conversation_checkpoint_update","conversation_state",1)
        assert state
        count = len(values(state,"turns"))
        calls = [json.dumps(c["messages" if mock.endpoint == CHAT else "input"]).count(TEXT) for c in mock.calls]
        print(mock.mode,uid,events,"aborted",aborted,"turns",count,"appended",len(appended),calls,flush=True)
        if uid == "before":
            assert events == ["queued","delivered"] and count == 2 + int(side)
        if uid == "after":
            assert not waiting
            new = branch in ("fresh","side")
            assert events == (["queued","delivered"] if new else ["delivered"])
            assert not aborted
            assert len(appended) == int(entry == "user" or new)
            assert calls[-2:] == [0,int(new)]
            assert "value-after" in json.dumps(mock.calls[-1])
        return state

    parent = ""
    if side:
        parent = invoke("parent",'action {user_message_action {user_message {text:"parent" message_id:"parent" mode:AGENT_MODE_AGENT}}}')
    initial = invoke("before",parent+' action {user_message_action {user_message {text:"start" message_id:"seed" mode:AGENT_MODE_AGENT}}}',kind)
    op = "resume_action" if style == "auto" else "summarize_action"
    summary = invoke("summary",initial+" action {"+op+" {}}")
    if style == "twice":
        summary = invoke("second",summary+" action {summarize_action {}}")
    assert len(values(summary,"summary_archives")) == (2 if style == "twice" else 1)
    mock.restart()
    prior = summary if branch == "wire" else parent
    result = invoke("after", prior+" action {resume_action {}}",retry)
    if side:
        assert len(values(result,"turns")) == 2 and not values(result,"summary_archives")
    else:
        assert len(values(result,"turns")) == len(values(summary,"turns")) + int(branch == "fresh")


if __name__ == "__main__":
    cases = [style+"-"+mode for style in ("manual","auto","twice")
             for mode in ("user-user-wire","inject-inject-local","inject-user-wire","user-inject-local",
                          "user-user-fresh","user-user-seed")]
    cases += [style+"-"+m for style in ("manual","twice")
              for m in ("user-inject-side","inject-user-side")]
    run_cases({CHAT:["chat-"+x for x in cases], RESPONSES:["responses-"+x for x in cases]},Compact,exercise)
