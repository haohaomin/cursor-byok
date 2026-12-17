"""Hold a synthetic Shell approval on direct Run and only execute this fixed local fixture."""
import json
import re
import subprocess
from time import monotonic, sleep

from cursor_loopback import CHAT, RESPONSES, ToolModel, run_cases, tool_history
from issue244_notifications import values
from pr493_run import direct_frames

COMMAND = "printf '已开始'; printf '退出前的诊断' >&2; exit 23"


class Model(ToolModel):
    tools = [("approve", "Shell", {"command": COMMAND, "block_until_ms": 1000})]

    def do_POST(self):
        if self.server.calls:
            self.server.resumed = monotonic()
        super().do_POST()


def exercise(port, codec, mock, db, env):
    request = ('run_request {conversation_id:"approval" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Wait for decision" '
               'message_id:"approve-request" mode:AGENT_MODE_AGENT}}}}')
    skipped = mock.mode.endswith("skip")
    started = "start" in mock.mode
    compressed = "gzip" in mock.mode
    requests, cards, turns, live = 0, [], 0, []
    for frame, send in direct_frames(port, mock.mode, codec, request, compressed):
        if "exec_server_message {" in frame:
            requests += 1
            assert requests == 1 and "shell_stream_args {" in frame
            assert values(frame, "command")[0].decode() == COMMAND
            assert "skip_approval: true" not in frame and "timeout: 1000\n" in frame
            assert "timeout_behavior: TIMEOUT_BEHAVIOR_BACKGROUND" in frame
            uid = re.search(r"\bid: (\d+)", frame)[1]
            eid = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
            prefix = "exec_client_message {id:" + uid + " exec_id:" + eid + " shell_stream {"
            opened = monotonic()
            sleep(3.1)
            decision = monotonic()
            assert len(mock.calls) == 1
            if skipped:
                send(prefix + 'rejected {reason:"user skipped"}}}')
            else:
                if started:
                    send(prefix + "start {}}}")
                # Do not execute any command text coming back from the service.
                result = subprocess.run(["/bin/sh", "-c", COMMAND], cwd=db.parent,
                                        capture_output=True, timeout=5,
                                        env={"HOME": str(db.parent), "PATH": "/usr/bin:/bin"})
                assert result.returncode == 23
                for key, data in [("stdout", result.stdout), ("stderr", result.stderr)]:
                    send(prefix + key + " {data:" + json.dumps(data.decode(), ensure_ascii=False) + "}}}")
                send(prefix + 'exit {code:23}}}')
            sleep(0.25)
            assert len(mock.calls) == 1
            closing = monotonic()
            send("exec_client_control_message {stream_close {id:" + uid + "}}")
        if "shell_tool_call_delta {" in frame:
            live.extend(values(frame, "content"))
        if "tool_call_completed {" in frame:
            cards.append(frame)
        assert "abort {" not in frame
        turns += int("turn_ended {" in frame)
    assert requests == len(cards) == turns == 1 and len(mock.calls) == 2
    assert decision - opened >= 3 and mock.resumed >= closing
    seen, saved = tool_history(mock, db)
    assert len(seen) == 1 and seen[0][0] == "approve" and saved[0][2]
    if skipped:
        assert seen[0][1] == "user skipped" and not live and "rejected {" in cards[0]
    else:
        assert live == [result.stdout, result.stderr] and "exit_code: 23" in cards[0]
        assert "exit code 23" in seen[0][1] and all(x.decode() in seen[0][1] for x in live)
    print(mock.mode, "decision ms", round((decision-opened)*1000),
          "close to model ms", round((mock.resumed-closing)*1000), flush=True)


if __name__ == "__main__":
    modes = ["start", "gzip-output", "gzip-skip"]
    run_cases({CHAT: ["chat-" + m for m in modes], RESPONSES: ["responses-" + m for m in modes]},
              Model, exercise)
