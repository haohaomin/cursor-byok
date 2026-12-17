"""Stop before any executable returns. Compare live and persisted native tool cards."""
from contextlib import closing
import sqlite3

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases, tool_history
from issue172_stop import ROOT, STOP
from issue244_notifications import decode, values

PATH = "/client/fixture"
CASES = {
    "Read": ("read", dict(path=PATH, offset=2, limit=3)),
    "Write": ("edit", dict(path=PATH, contents="never sent")),
    "Delete": ("delete", dict(path=PATH)),
    "Task": ("task", dict(description="Inspect", prompt="Inspect fixture", subagent_type="generalPurpose")),
    "Grep": ("grep", dict(pattern="fixture")),
    "Glob": ("glob", dict(glob_pattern="*.rs")),
    "ReadLints": ("read_lints", dict(paths=[PATH])),
    "Shell": ("shell", dict(command="printf sample", block_until_ms=10000)),
}


class Provider(ToolModel):
    @property
    def tools(self):
        name = self.server.mode.split("-")[-1]
        return [("job", name, CASES[name][1]), None]

    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    name = mock.mode.split("-")[-1]
    expected = CASES[name][0] + "_tool_call {"
    request = ROOT + ('action {user_message_action {user_message {text:"Stop this" '
                      'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    live = []
    sent = False
    for frame, append in frames(port, mock.mode, codec, request, "run was cancelled"):
        if "exec_server_message {" in frame:
            assert not sent
            sent = True
            append(STOP)
        if "tool_call_completed {" in frame:
            live.append(frame)
    assert sent and len(live) == len(mock.calls) == 1, mock.mode
    mock.restart()
    checkpoint = ""
    for frame, _ in frames(port, "resume", codec, ROOT + 'action {resume_action {}}}'):
        assert "exec_server_message {" not in frame, "cancelled tool dispatched again"
        if "conversation_checkpoint_update {" in frame:
            checkpoint = frame
    seen, saved = tool_history(mock, db, ("cancelled", "completed"))
    assert len(saved) == 1 and saved[0][2] and "cancelled" in seen[0][1]
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        turn, = values(checkpoint, "turns")
        steps = values(decode(conn, codec, "ConversationTurnStructure", turn), "steps")
        cards = [decode(conn, codec, "ConversationStep", step) for step in steps]
    persisted, = [step for step in cards if 'tool_call_id: "job"' in step]
    for card in [live[0], persisted]:
        assert expected in card and "cursor-byok-compat" not in card, (mock.mode, card[:400])
        assert "success {" not in card and "cancelled" in card
        if name == "Shell":
            assert "aborted: true" in card
        if name == "Read":
            assert "offset: 2" in card and "limit: 3" in card
        if name in ("Read", "Delete", "Write"):
            assert PATH in card
    print(mock.mode, "live and restored cancellation", flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat-" + name for name in CASES],
               RESPONSES: ["responses-" + name for name in CASES]}, Provider, exercise)
