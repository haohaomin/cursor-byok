"""Switch the selected file before a summary, then switch again while it is retried."""
from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path

from cursor_loopback import CHAT, RESPONSES, LOCAL, ToolModel, frames, run_cases


class Switching(ToolModel):
    tools = [None] * 10

    def reply_frames(self, reply):
        step = len(self.server.calls)
        if step in (2, 3):
            self.server.choose("during.md" if step == 2 else "after.md")
            yield {"type": "error", "code": "context_length_exceeded", "message": "input refused"}
        else:
            if step == 1:
                marker = "SEED" * 2048
                if self.path == CHAT:
                    reply["choices"][0]["delta"]["content"] = marker
                else:
                    reply["response"]["output"][0]["content"][0]["text"] = marker
            yield reply

    def log_message(self, *_):
        pass


def exercise(port, codec, mock, db, env):
    def api(path="compaction", method="GET", payload=None):
        with closing(HTTPConnection(LOCAL, port, timeout=10)) as client:
            client.request(method, "/__byok-api__/api/settings/" + path,
                           json.dumps(payload) if payload is not None else None,
                           {"Content-Type": "application/json"})
            reply = client.getresponse()
            data = reply.read()
            assert reply.status == 200, (reply.status, data[:300])
            return json.loads(data)

    def choose(name):
        value = api(method="PATCH", payload={"auto_compaction_prompt_file": name})
        assert value["auto_compaction_prompt_file"] == name

    root = Path(env["HOME"]) / ".cursor-byok-v3/prompts"
    for key in ["before", "during", "after"]:
        (root / (key + ".md")).write_text("USE_" + key.upper())
    choose("before.md")
    mock.choose = choose
    state = ""

    def turn(label, text, *, error=None):
        nonlocal state
        request = ('run_request {conversation_id:"test" requested_model {model_id:"test-model"} ' +
                   state + ' action {user_message_action {user_message {text:"' + text +
                   '" message_id:"' + label + '" mode:AGENT_MODE_AGENT}}}}')
        for frame, _ in frames(port, label, codec, request, error):
            if "conversation_checkpoint_update {" in frame:
                state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
        assert state

    def instructions(index=-1):
        call = mock.calls[index]
        if mock.endpoint == RESPONSES:
            return call["instructions"]
        return call["messages"][0]["content"]

    turn("seed", "start")
    turn("next", "continue")
    turn("summary", "/summarize")
    observed = [instructions(i).splitlines()[0][:24] for i in range(len(mock.calls))]
    print(mock.mode, observed, flush=True)
    assert len(observed) >= 6
    assert all(text == "USE_DURING" for text in observed[2:-2]), observed
    assert observed[-1] == "USE_AFTER"
    assert all(not req.get("tools") for req in mock.calls[2:-2])


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Switching, exercise)
