"""Replay a user input after a process restart, during the next Read and after TurnEnded."""
from contextlib import closing
import json
from pathlib import Path
import re
import sqlite3
import subprocess

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases, tool_history
from issue244_notifications import decode, values

USER = "msg:重传:1"
CLAIM = "claim:42:retry"
TEXT = "same-followup"
MODES = ["inject-user", "user-inject", "inject-inject", "user-user",
         "inject-ended", "user-ended", "inject-fresh", "user-fresh"]


class Model(ToolModel):
    def do_POST(self):
        # Each of the two successive Runs asks for one Read and then stops.
        self.tools = [("before", "Read", {"path": "/client/before"})]
        if len(self.server.calls) >= 2:
            self.tools += [None, ("after", "Read", {"path": "/client/after"})]
        if len(self.server.calls) >= 4:
            raise AssertionError("unexpected extra model request")
        super().do_POST()


def action(mode, run, user_id):
    user = f'user_message {{message_id:"{user_id}" text:"{TEXT}" mode:AGENT_MODE_AGENT}}'
    if mode == "inject":
        body = ('inject_context_action {injection_id:"' + CLAIM + '" expected_run_id:"' + run +
                '" user_context {' + user + '}}')
        receipt = CLAIM
    else:
        body = "user_message_action {" + user + "}"
        receipt = "user-message:" + user_id
    return "conversation_action {" + body + "}", receipt


def read(frame, phase):
    assert "read_args {" in frame and "/client/" + phase in frame
    uid = re.search(r"\bid: (\d+)", frame)[1]
    eid = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
    return ("exec_client_message {id:" + uid + " exec_id:" + eid +
            ' read_result {success {path:"/client/' + phase + '" content:"value-' + phase + '"}}}')


def check_manager(user_id, events):
    probe = Path(__file__).with_name("issue155_337_turn_end.mjs")
    subprocess.run(["node", probe, "", json.dumps({"id": user_id, "events": events})],
                   stdout=subprocess.DEVNULL, check=True)


def exercise(port, codec, mock, db, env, *, transport=frames):
    _, first, retry, source = mock.mode.split("-")
    base = 'run_request {conversation_id:"cross" requested_model {model_id:"test-model"} '
    request = base + ('action {user_message_action {user_message {text:"Begin" '
                      'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    state = None
    for current, phase in [(first, "before"), (retry, "after")]:
        if phase == "after":
            mock.restart()
            checkpoint = state if source == "explicit" else ""
            request = base + checkpoint + " action {resume_action {}}}"
            state = None
        user_id = USER + ":next" if current == "fresh" else USER
        msg, expected = action(current, phase, user_id)
        ended = 0
        receipts, appended, events = [], [], []
        waiting = None
        for frame, append in transport(port, phase, codec, request):
            if "exec_server_message {" in frame:
                reply = read(frame, phase)
                if current == "ended":
                    append(reply)
                elif phase == "before" or current == "fresh":
                    append(reply, msg)
                else:
                    waiting = reply
                    append(msg, msg)
            if current == "ended" and "turn_ended {" in frame:
                ended += 1
                assert ended == 1, "retransmission started an extra turn"
                append(msg, msg)
            if "exec_server_control_message {" in frame:
                raise AssertionError("retransmission aborted the new Read")
            if "context_injection_state {" in frame and "delivered {" in frame:
                receipts.append(values(frame, "injection_id")[0].decode())
                events.append(["contextInjectionState", receipts[-1]])
                if waiting:
                    append(waiting)
                    waiting = None
            if "user_message_appended {" in frame:
                appended.append(values(frame, "message_id")[0].decode())
                events.append(["userMessageAppended", appended[-1]])
            if "conversation_checkpoint_update {" in frame:
                state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
        assert ended == int(current == "ended")
        assert waiting is None and receipts == ([] if ended else [expected]), receipts
        expect_user_ack = phase == "before" or current != "inject"
        assert appended == ([user_id] if expect_user_ack else []), appended
        if phase == "after" and current != "inject":
            check_manager(user_id, events)
        assert len(values(state, "turns")) == 2 + int(current == "fresh")
    assert len(mock.calls) == 4
    seen, saved = tool_history(mock, db, ("completed", "completed"))
    assert seen == [("before", "value-before"), ("after", "value-after")], seen
    assert all(not error for _, _, error in saved)
    key = "messages" if mock.endpoint == CHAT else "input"
    counts = [json.dumps(call[key]).count(TEXT) for call in mock.calls]
    assert counts == [0, 1, 1, 1 + int(retry == "fresh")], counts
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        last = decode(conn, codec, "ConversationTurnStructure", values(state, "turns")[1])
        user = decode(conn, codec, "UserMessage", values(last, "user_message")[0])
        assert values(user, "message_id") == [USER.encode()]
        assert ("turn_steer: true" in user) == (first == "inject")
    print(mock.mode, "turns", len(values(state, "turns")), "4 calls, both Reads successful", flush=True)


if __name__ == "__main__":
    cases = [mode + "-" + source for mode in MODES for source in ("explicit", "omitted")]
    run_cases({CHAT: ["chat-" + m for m in cases],
               RESPONSES: ["responses-" + m for m in cases]}, Model, exercise)
