"""Replay the same opaque input ID after changing only a role permission and compacting."""
import json
import re

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_live_role import Provider
from issue251_readonly import CONTEXT


def exercise(port, codec, mock, db, env):
    mock.tools = [None] * 12
    root = ('run_request {conversation_id:"role" requested_model {model_id:"test-model"} '
            'subagent_type_name:"Inspector" ')
    def send(key, state="", context=""):
        if key.startswith("digest"):
            action = 'summarize_action {}'
        else:
            action = ('user_message_action {user_message {text:"Review" message_id:"same:opaque%_:id" '
                      'mode:AGENT_MODE_AGENT} ' + context + '}')
        request = root + state + "action {" + action + "}}"
        result = ""
        for frame, _ in frames(port, key, codec, request):
            assert "exec_server_message {" not in frame
            if "conversation_checkpoint_update {" in frame:
                result = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
        assert result
        mode = re.search(r"^  mode: AGENT_MODE_(\w+)", result, re.M)[1]
        print(mock.mode, key, mode, result.count("summary_archives:"), flush=True)
        return result, mode

    readonly = "-restrict-" in mock.mode
    reader = CONTEXT
    writer = CONTEXT.replace("MODE_READONLY", "MODE_DEFAULT")
    initial, old = send("first", context=writer if readonly else reader)
    updated, current = send("changed", initial, reader if readonly else writer)
    assert old != current and current == ("ASK" if readonly else "AGENT")
    mock.restart()
    state, _ = send("digest", updated)
    assert "summary_archives:" in state
    mock.restart()
    replay, result = send("retry", state if mock.mode.endswith("wire") else "")
    assert result == current, (mock.mode, current, result)
    key = "messages" if mock.endpoint == CHAT else "input"
    assert mock.calls[-1][key] == mock.calls[1][key]
    assert replay.count("turns:") == 1
    assert "Apply changes" not in json.dumps(mock.calls)
    mock.restart()
    _, previous = send("back", initial)
    assert previous == old and mock.calls[-1][key] == mock.calls[0][key]


if __name__ == "__main__":
    modes = [a + "-" + b for a in ("restrict", "grant") for b in ("wire", "local")]
    run_cases({CHAT: ["chat-" + mode for mode in modes],
               RESPONSES: ["responses-" + mode for mode in modes]}, Provider, exercise)
