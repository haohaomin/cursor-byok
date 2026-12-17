"""Observe delayed toolbar updates after completion, explicit clear and real pauses."""
import re
from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_live_role import Provider
from issue244_notifications import values


def exercise(port,codec,mock,db,env):
    case = mock.mode.split("-")[-1]
    mock.tools = [("create","CreateGoal",{"objective":"Test goal"})] + [None]*10
    base = ('run_request {conversation_id:"goals" agent_session_id:"root" '
            'requested_model {model_id:"test-model"} ')

    def run(uid, prior="", user=False):
        action = ('user_message_action {request_context {} user_message {text:"' + uid +
                  '" message_id:"' + uid + '" mode:AGENT_MODE_AGENT}}') if user else "goal_continuation_action {}"
        state, before = "", len(mock.calls)
        for frame,_ in frames(port,uid,codec,base+"action {"+action+"} "+prior+"}"):
            assert "exec_server_message {" not in frame
            if "conversation_checkpoint_update {" in frame:
                state = frame.replace("conversation_checkpoint_update","conversation_state",1)
        assert state
        goal = re.search(r"GOAL_STATUS_(\w+)",state)
        print(mock.mode, uid, goal[1] if goal else "-",len(mock.calls)-before,
              "turns",len(values(state,"turns")),"archive",len(values(state,"summary_archives")),flush=True)
        return state

    original = run("create",user=True)
    assert "GOAL_STATUS_ACTIVE" in original
    pause = original.replace("GOAL_STATUS_ACTIVE","GOAL_STATUS_PAUSED")
    if case in ("removed","archived","archivedActive"):
        selected = original if case == "removed" else run("/summarize", original, True)
        clear = re.sub(r"\n  goal_state \{.*?\n  \}", "", selected, flags=re.S)
        assert "goal_state {" not in clear
        current = run("remove", clear)
        assert "goal_state {" not in current
    elif case == "pause":
        current = run("pause",pause)
    elif case in ("clear","clearWire"):
        current = run("clear",original.replace("GOAL_STATUS_ACTIVE","GOAL_STATUS_CLEARED"))
    else:
        mock.tools[len(mock.calls)] = ("finish","UpdateGoal",{"status":"complete"})
        current = run("finish",original,True)
        assert "GOAL_STATUS_COMPLETE" in current
        if case == "summary":
            current = run("/summarize",current,True)
    mock.restart()
    before = len(mock.calls)
    late = run("late", original if case in ("archivedActive","doneWire","clearWire") else pause)
    assert values(late,"turns") == values(current,"turns")
    assert values(late,"summary_archives") == values(current,"summary_archives")
    assert len(mock.calls) == before
    mock.restart()
    stale = pause if case in ("removed","doneWire","clearWire") else ""
    question = run("question",stale,True)
    assert len(mock.calls) == before + 1
    wake = run("wake",question)
    assert len(mock.calls) == before + 1 + int(case == "pause")
    for state in (late, question, wake):
        if case == "pause":
            assert ("GOAL_STATUS_PAUSED" if state == late else "GOAL_STATUS_ACTIVE") in state
        elif case in ("removed","archived","archivedActive"):
            assert "goal_state {" not in state
        else:
            assert ("GOAL_STATUS_CLEARED" if case.startswith("clear") else "GOAL_STATUS_COMPLETE") in state


if __name__ == "__main__":
    cases = ["done","summary","clear","pause","removed","doneWire","clearWire","archived","archivedActive"]
    run_cases({CHAT:["chat-"+m for m in cases],RESPONSES:["responses-"+m for m in cases]},Provider,exercise)
