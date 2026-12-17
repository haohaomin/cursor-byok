"""Replay an inherited Plan input after switching branches and restarting the server."""
import json
import re

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_notifications import values
from issue296_endings import raw
from issue296_recovery import Model


def exercise(port, codec, mock, db, env):
    path = str(db.parent / "source.rs")
    edit = dict(path=path, old_string="before", new_string="after")
    mock.tools = [None, ("original", "StrReplace", edit), None, None,
                  ("retry", "StrReplace", edit), None, None]

    def run(uid, user, mode="", state=""):
        spec = "mode:AGENT_MODE_" + mode if mode else ""
        request = ('run_request {conversation_id:"plan-retry" requested_model {model_id:"test-model"} '
                   'action {user_message_action {user_message {text:"revise" message_id:"' + user +
                   '" ' + spec + '}}} ' + state + '}')
        checkpoint, execs = "", []
        for frame, append in frames(port, uid, codec, request):
            if "exec_server_message {" in frame:
                assert raw(frame, "path").decode() == path
                number = re.search(r"\bid: (\d+)", frame)
                exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
                if "read_args {" in frame:
                    execs.append("read")
                    result = 'read_result {success {content:"before"'
                else:
                    assert "write_args {" in frame
                    execs.append("write")
                    result = 'write_result {success {file_content_after_write:"after"'
                append("exec_client_message {id:" + (number[1] if number else "0") +
                       " exec_id:" + exec_id + " " + result + " path:" + json.dumps(path) + "}}}")
            if "conversation_checkpoint_update {" in frame:
                checkpoint = frame.replace("conversation_checkpoint_update {", "conversation_state {", 1)
        active = re.search(r"^  mode: AGENT_MODE_(\w+)", checkpoint, re.M)[1]
        print(mock.mode, uid, active, execs, len(values(checkpoint, "turns")), flush=True)
        return checkpoint, active, execs

    target = mock.mode.split("-")[-1].upper()
    initial, switched = ("AGENT", target) if target in ("PLAN", "ASK") else ("PLAN", "AGENT")
    seed, _, _ = run("seed", "seed", initial)
    original, mode, execs = run("first", "same", state=seed)
    assert mode == initial and execs == ([] if initial == "PLAN" else ["read", "write"])
    other, mode, _ = run("switch", "another", switched)
    assert mode == switched
    mock.restart()
    explicit = mock.mode.endswith("explicit")
    retried, mode, execs = run("retry", "same", "AGENT" if explicit else "",
                               "" if mock.mode.endswith("local") else other)
    assert execs == (["read", "write"] if explicit else [])
    assert mode == ("AGENT" if explicit else "ASK" if switched == "ASK" else "PLAN")
    assert values(retried, "turns")[:-1] == values(seed, "turns")
    assert len(values(retried, "turns")) == len(values(original, "turns"))
    if not explicit and initial == 'PLAN':
        key = "messages" if mock.endpoint == CHAT else "input"
        for field in [key, "tools", "instructions"]:
            assert mock.calls[1].get(field) == mock.calls[4].get(field)
    mock.restart()
    current, continued, _ = run("reopen", "fresh")
    assert continued == mode and values(current, "turns")[:-1] == values(retried, "turns")
    assert len(mock.calls) == 7


if __name__ == "__main__":
    cases = ["wire", "local", "explicit", "plan", "ask"]
    run_cases({CHAT: ["chat-" + m for m in cases],
               RESPONSES: ["responses-" + m for m in cases]}, Model, exercise)
