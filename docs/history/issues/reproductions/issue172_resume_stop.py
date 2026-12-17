"""Stop during the first Blob acknowledgement of a resumed tool batch."""
from contextlib import closing
import json
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue172_resume_context import Provider, interrupt
from issue172_stop import ROOT, STOP
from issue244_notifications import values, decode


def exercise(port, codec, mock, db, env):
    original = interrupt(port, codec, mock)
    resume = ROOT + original + 'action {resume_action {request_context {hooks_additional_context:"NEW_CONTEXT"}}}}'
    stopped = False
    checkpoints = []
    cards = []

    def stop_at_blob(frame, ack):
        nonlocal stopped
        if stopped:
            return (ack,)
        stopped = True
        return (STOP, ack)

    for frame, _ in frames(port, "recovery", codec, resume, "run was cancelled", reply_set=stop_at_blob):
        assert "exec_server_message {" not in frame, "executed after stop"
        if "conversation_checkpoint_update {" in frame:
            checkpoints.append("pending_tool_calls:" in frame)
        if "tool_call_completed {" in frame:
            cards.append(frame)
    assert stopped and len(mock.calls) == 1
    assert checkpoints[0] and not checkpoints[-1], checkpoints
    assert len(cards) == 1 and "cancelled" in cards[0], cards
    mock.restart()
    request = ROOT + original + 'action {resume_action {}}}'
    state = ""
    for frame, _ in frames(port, "again", codec, request):
        assert "exec_server_message {" not in frame, "manual stop lost on restart"
        if "conversation_checkpoint_update {" in frame:
            state = frame
    assert len(mock.calls) == 2
    history = json.dumps(mock.calls[-1]["messages" if mock.endpoint == CHAT else "input"])
    assert history.count("NEW_CONTEXT") == history.count("Tool execution was cancelled") == 1
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        turn, = values(state, "turns")
        steps = values(decode(conn, codec, "ConversationTurnStructure", turn), "steps")
        tools = [decode(conn, codec, "ConversationStep", step) for step in steps]
        card, = [item for item in tools if 'tool_call_id: "job"' in item]
        assert "cancelled" in card and "cursor-byok-compat" not in card
    print(mock.mode, "stopped during publication", checkpoints, flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat-read", "chat-shell"], RESPONSES: ["responses-read", "responses-shell"]},
              Provider, exercise)
