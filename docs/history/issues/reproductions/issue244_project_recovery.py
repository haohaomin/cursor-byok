"""Decode local project message cards on each new connection without SQLite access."""
from hashlib import sha256
import re
import subprocess

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases
from issue244_notifications import values
from issue296_endings import raw

CARDS = ("Started checks", "Resumed checks", "Finished checks")


class Provider(ToolModel):
    tools = [item for index, text in enumerate(CARDS)
             for item in [(f"send-{index}", "SendMessage", {"message": text}), None]]


def exercise(port, codec, mock, db, env):
    def run(uid, action, expected):
        request = ('run_request {conversation_id:"project" requested_model {model_id:"test-model"} '
                   'action {' + action + '}}')
        cache, live, state, ended = {}, [], "", 0

        def receive(frame):
            key, data = raw(frame, "blob_id"), raw(frame, "blob_data")
            assert key == sha256(data).digest() and key not in cache
            cache[key] = data

        def decode(kind, key):
            return subprocess.check_output([*codec, "--decode=agent.v1." + kind], input=cache[key]).decode()

        def cards(snapshot):
            found = []
            for key in values(snapshot, "turns"):
                turn = decode("ConversationTurnStructure", key)
                decode("UserMessage", raw(turn, "user_message"))
                steps = values(turn, "steps")
                for index in re.findall(r"send_message_step_indices: (\d+)", turn):
                    step = decode("ConversationStep", steps[int(index)])
                    assert "send_message_tool_call {" in step and "success {" in step
                    found.append((raw(step, "message_id").decode(), raw(step, "content").decode()))
            return found

        for frame, _ in frames(port, uid, codec, request, observe_set=receive):
            assert "exec_server_message {" not in frame, frame[:300]
            ended += "turn_ended {" in frame
            if "tool_call_completed {" in frame and "send_message_tool_call {" in frame:
                assert "success {" in frame
                live.append(raw(frame, "content").decode())
            if "text_delta {" in frame:
                assert not any(text in frame for text in CARDS)
            if "conversation_checkpoint_update {" in frame:
                state = frame
                assert "is_root_project_conversation: true" in state
                assert all(k in cache for k in values(state, "root_prompt_messages_json"))
                assert cards(state) in (expected[:-1], expected), (uid, cards(state))
        assert ended == 1 and state and cards(state) == expected
        assert live == [expected[-1][1]], (uid, live)
        print(mock.mode, uid, "cards", cards(state), "live", live, "calls", len(mock.calls), flush=True)

    actions = [
        'user_message_action {request_context {} user_message {text:"Update" message_id:"seed" '
        'mode:AGENT_MODE_AGENT project_details {name:"test-project"}}}',
        'resume_action {request_context {}}',
        'background_task_completion_action {request_context {} completions {task_id:"12345" '
        'kind:1 status:1 reason:1 title:"Local check" detail:"exit code 0"}}',
    ]
    for i, action in enumerate(actions):
        if i:
            mock.restart()
        run(f"project-{i}", action, [(f"send-{n}", CARDS[n]) for n in range(i + 1)])
        assert len(mock.calls) == (i + 1) * 2
    key = "messages" if mock.endpoint == CHAT else "input"
    for before, after in zip(mock.calls, mock.calls[1:]):
        assert before[key] == after[key][:len(before[key])]
        assert before["tools"] == after["tools"]


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Provider, exercise)
