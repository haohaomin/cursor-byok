"""Check which Review snapshots reach a fresh client after server restart and branch selection."""
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases
from issue244_notifications import values
from issue296_endings import raw


class Model(ToolModel):
    @property
    def tools(self):
        return self.server.tools


def exercise(port, codec, mock, db, env):
    path = db.parent / "history.txt"
    original, first, last = "初始\r\n", "first\n", "last\n"
    path.write_bytes(original.encode())
    mock.tools = [("edit1", "Write", dict(path=str(path), contents=first)), None,
                  ("edit2", "Write", dict(path=str(path), contents=last)), None, None, None, None]
    snapshots = {sha256(t.encode()).digest(): t for t in (original, first, last)}

    restored = None

    def run(uid, expected, state="", write=False):
        nonlocal restored
        request = ('run_request {conversation_id:"history" requested_model {model_id:"test-model"} '
                   'action {user_message_action {user_message {text:"continue" message_id:"' + uid +
                   '" mode:AGENT_MODE_AGENT}}} ' + state + '}')
        delivered, actions, checkpoint = {}, [], ""
        received = {}

        def decode(kind, digest):
            assert digest in received, (uid, "missing", kind)
            return subprocess.check_output([*codec, "--decode=agent.v1." + kind],
                                           input=received[digest]).decode()

        def check_history():
            users, edits = [], []
            for turn_id in values(checkpoint, "turns"):
                turn = decode("ConversationTurnStructure", turn_id)
                user_id = raw(turn, "user_message")
                users.append(raw(decode("UserMessage", user_id), "message_id").decode())
                assert list(received).index(user_id) < list(received).index(turn_id)
                for step_id in values(turn, "steps"):
                    step = decode("ConversationStep", step_id)
                    assert list(received).index(step_id) < list(received).index(turn_id)
                    if "edit_tool_call {" in step:
                        assert "success {" in step and "diff_string:" in step
                        edits.append(raw(step, "tool_call_id").decode())
            expected_users = ["first", "later"] if uid == "fresh" else ["first", "earlier"]
            assert users[:2] == expected_users, users
            assert edits == (["edit1", "edit2"] if uid == "fresh" else ["edit1"]), edits

        def observe(frame):
            digest = raw(frame, "blob_id")
            data = raw(frame, "blob_data")
            assert digest == sha256(data).digest() and digest not in received
            received[digest] = data
            if digest in snapshots:
                delivered[digest] = data.decode()

        for frame, append in frames(port, uid, codec, request, observe_set=observe):
            if "exec_server_message {" in frame:
                assert write and raw(frame, "path").decode() == str(path)
                number = re.search(r"\bid: (\d+)", frame)
                exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
                if "read_args {" in frame:
                    actions.append("read")
                    result = "read_result {success {content:" + json.dumps(path.read_bytes().decode())
                else:
                    assert "write_args {" in frame and raw(frame, "file_text") == expected.encode()
                    actions.append("write")
                    path.write_bytes(expected.encode())
                    result = "write_result {success {file_content_after_write:" + json.dumps(expected)
                append("exec_client_message {id:" + (number[1] if number else "0") +
                       " exec_id:" + exec_id + " " + result + " path:" + json.dumps(str(path)) + "}}}")
            if "conversation_checkpoint_update {" not in frame:
                continue
            checkpoint = frame.replace("conversation_checkpoint_update {", "conversation_state {", 1)
            if write:
                continue
            assert checkpoint.count("file_states_v2 {") == 1
            file = checkpoint.split("file_states_v2 {")[1].split("\n  }")[0]
            before, after = raw(file, "initial_content"), raw(file, "content")
            assert snapshots[before] == original and snapshots[after] == expected
            if state:
                assert not delivered, "client already supplied both file IDs"
                assert not set(values(state, "turns")).intersection(received), "repeated supplied turn"
            else:
                check_history()
                assert set(delivered) == {before, after}, (uid, "snapshot count", len(delivered))
        assert checkpoint and actions == (["read", "write"] if write else [])
        print(mock.mode, uid, "snapshot count", len(delivered), flush=True)
        if not write and not state:
            sample = dict(name=uid, before=delivered[before], after=delivered[after],
                          disk=path.read_bytes().decode(), expected="modified")
            subprocess.run(["node", Path(__file__).with_name("issue296_endings.mjs"), "--stdin"],
                           input=json.dumps(sample).encode(), check=True)
            if uid == "fresh":
                sample["prior"] = prior
            result = subprocess.check_output(
                ["node", Path(__file__).with_name("issue341_checkout.mjs")],
                input=json.dumps(sample).encode(),
            )
            if uid == "fresh":
                restored = json.loads(result)["restored"]
        return checkpoint

    early = run("first", first, write=True)
    prior = path.read_bytes().decode()
    run("later", last, early, write=True)
    mock.restart()
    run("fresh", last)
    # Persist the renderer's in-memory checkout in this run's disposable workspace.
    assert restored == prior == first
    path.write_bytes(restored.encode())
    run("earlier", first, early)
    mock.restart()
    run("fresh-branch", first)
    assert len(mock.calls) == 7


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Model, exercise)
