"""Exercise prompt selection through real management requests and isolated model traffic."""
from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path

from cursor_loopback import CHAT, RESPONSES, LOCAL, ToolModel, frames, run_cases


class Model(ToolModel):
    tools = [None] * 30

    def do_POST(self):
        if not self.server.reject:
            return super().do_POST()
        self.server.reject = False
        self.server.calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        event = {"type": "error", "code": "context_length_exceeded", "message": "input refused"}
        data = ("data: " + json.dumps(event) + "\n\n").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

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

    mock.reject = False
    key = "auto_compaction_prompt_file"
    root = Path(env["HOME"]) / ".cursor-byok-v3/prompts"
    catalog = api("compaction/prompt-files")
    assert Path(catalog["directory"]).resolve() == root.resolve()
    assert "brief.md" in catalog["files"] and len(catalog["files"]) == 11
    assert api()[key] == ""
    (root / "compaction.md").write_text("STALE_MARKER")
    custom = root / "项目交接.md"
    custom.write_text("CUSTOM_MARKER {{FAKE_MODEL_NAME}}")
    assert custom.name in api("compaction/prompt-files")["files"]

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
    turn("default", "/summarize")
    builtin = instructions()
    assert "STALE_MARKER" not in builtin
    choose(custom.name)
    for i in range(265):
        (root / f"{i:03}.md").write_text("extra")
    mock.restart()
    names = api("compaction/prompt-files")["files"]
    print(mock.mode, "catalog", len(names), "last", names[-1],
          "selected", api()[key], "present", custom.name in names, flush=True)
    assert len(names) == len(set(names)) == 256
    assert names == [f"{i:03}.md" for i in range(255)] + [custom.name]
    assert api()[key] == custom.name and custom.read_text().startswith("CUSTOM_MARKER")
    turn("manual", "/summarize")
    assert instructions() == "CUSTOM_MARKER Test", str(instructions())[:160]
    custom.write_text("EDITED_MARKER {{FAKE_MODEL_NAME}}")
    mock.reject = True
    turn("overflow", "continue")
    assert instructions(-2).startswith("EDITED_MARKER Test\n\n")
    assert not mock.calls[-2].get("tools")
    custom.write_bytes(bytes([255]))
    count = len(mock.calls)
    turn("invalid", "/summarize", error="cannot read compaction prompt")
    assert len(mock.calls) == count
    api("cursor-prompts", "PUT", {"enabled": True, "common_prefix": "",
                                  "modes": {"compaction": "OVERRIDE_MARKER {{FAKE_MODEL_NAME}}"}})
    turn("override", "/summarize")
    assert instructions() == "OVERRIDE_MARKER Test"
    api("cursor-prompts", "PUT", {"enabled": False, "common_prefix": "", "modes": {}})
    custom.rename(root / "moved.md")
    assert custom.name not in api("compaction/prompt-files")["files"]
    turn("missing", "/summarize")
    assert instructions() == builtin
    choose("brief.md")
    assert api("compaction/prompt-files")["files"][-1] == "brief.md"
    turn("bundled", "/summarize")
    assert instructions() == (root / "brief.md").read_text().replace("{{FAKE_MODEL_NAME}}", "Test")
    choose("")
    assert api("compaction/prompt-files")["files"][-1] == "255.md"
    turn("reset", "/summarize")
    assert instructions() == builtin
    print(mock.mode, len(mock.calls), "calls, startup, reload, restart, invalid, override, missing, bundled, reset OK")


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Model, exercise)
