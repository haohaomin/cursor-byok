"""Stop a batch after a Read and two duplicate follow-ups, then retry after restart."""
import json
from pathlib import Path
import subprocess

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases, tool_history
from issue172_stop import ROOT, STOP
from issue244_notifications import values
from issue337_replay import TEXT, action, read


class Mock(ToolModel):
    tools = [("before", "Read", {"path": "/client/before"}), None, None]


def exercise(port, codec, mock, db, env):
    start = ROOT + ('action {user_message_action {user_message {text:"Read and wait" '
                    'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    inject, claim = action("inject", mock.mode, "stop-injected")
    user, receipt = action("user", mock.mode, "stop-ordinary")
    pairs = [(inject, claim), (user, receipt)]
    if mock.mode.endswith("user"):
        pairs.reverse()
    first, second = [msg for msg, _ in pairs]
    rejected = []
    cards = 0
    for frame, append in frames(port, mock.mode, codec, start, "run was cancelled"):
        if "exec_server_message {" in frame:
            batch = [first, first, second, second]
            if "-around-" in mock.mode:
                batch = [first, second, STOP, second, first]
            elif "-late-" in mock.mode:
                batch.insert(0, STOP)
            elif "-split-" in mock.mode:
                batch.insert(2, STOP)
            else:
                batch.append(STOP)
            append(read(frame, "before"), *batch)
        if "context_injection_state {" in frame:
            assert "rejected {" in frame, frame
            rejected.append(values(frame, "injection_id")[0].decode())
        assert "user_message_appended {" not in frame
        cards += int("tool_call_completed {" in frame)
    assert cards == len(mock.calls) == 1
    if "-split-" in mock.mode or "-around-" in mock.mode:
        # Separate consumers may race. Every unique ID needs exactly one receipt.
        assert sorted(rejected) == sorted(key for _, key in pairs), rejected
    else:
        assert rejected == [key for _, key in pairs], rejected
    probe = Path(__file__).with_name("issue155_337_turn_end.mjs")
    events = [["contextInjectionState", key, "rejected"] for key in rejected]
    subprocess.run(["node", probe, "", json.dumps({"id": "stop-ordinary", "events": events,
                                                  "rejectedClaim": claim})], check=True)
    mock.restart()
    for frame, _ in frames(port, "resume", codec, ROOT + "action {resume_action {}}}"):
        assert "exec_server_message {" not in frame
    assert len(mock.calls) == 2 and TEXT not in json.dumps(mock.calls[1])
    seen, _ = tool_history(mock, db, ("cancelled", "completed"))
    assert seen == [("before", "value-before")], seen
    retry = "retry"
    msg, expected = action(mock.mode.split("-")[-1], retry,
                           "stop-ordinary" if first == user else "stop-injected")
    delivered = []
    for frame, _ in frames(port, retry, codec, ROOT + "action {resume_action {}}}", queued=(msg, msg)):
        if "context_injection_state {" in frame and "delivered {" in frame:
            delivered.append(values(frame, "injection_id")[0].decode())
        assert "exec_server_message {" not in frame
    assert delivered == [expected], delivered
    assert len(mock.calls) == 3 and json.dumps(mock.calls[2]).count(TEXT) == 1
    print(mock.mode, "two rejections, one saved Read, one delivery on explicit retry", flush=True)


if __name__ == "__main__":
    def cases(prefix):
        return [prefix + order + kind for order in ("-", "-late-", "-split-", "-around-")
                for kind in ("inject", "user")]
    run_cases({CHAT: cases("chat"), RESPONSES: cases("responses")}, Mock, exercise)
