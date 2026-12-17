"""Verify that a reconnecting Cursor peer can open TodoWrite state without the SQLite store."""
from hashlib import sha256
import re
import subprocess

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases
from issue244_notifications import values
from issue296_endings import raw
from pr493_run import direct_frames


class Provider(ToolModel):
    tools = [
        ("seed", "TodoWrite", {"merge": False, "todos": [
            {"id": "read", "content": "Inspect fixture", "status": "completed"},
            {"id": "test", "content": "Run checks", "status": "in_progress", "dependencies": ["read"]}]}),
        None, None, None,
        ("update", "TodoWrite", {"merge": True, "todos": [{"id": "test", "status": "completed"}]}),
        None,
    ]


def exercise(port, codec, mock, db, env):
    def run(uid, text, prior="", direct=False):
        request = ('run_request {conversation_id:"todos" requested_model {model_id:"test-model"} '
                   'action {user_message_action {user_message {text:"' + text + '" message_id:"' + uid +
                   '" mode:AGENT_MODE_AGENT}}} ' + prior + '}')
        cache = {}
        known = set(values(prior, "todos"))
        state, updates = "", []

        def receive(frame):
            blob = raw(frame, "blob_id")
            data = raw(frame, "blob_data")
            assert blob == sha256(data).digest() and blob not in cache
            assert blob not in known, "client already supplied this todo"
            cache[blob] = data

        stream = direct_frames(port, uid, codec, request) if direct else frames(
            port, uid, codec, request, observe_set=receive)
        for frame, _ in stream:
            if "kv_server_message {" in frame:
                receive(frame)
            assert "exec_server_message {" not in frame
            if "update_todos_tool_call {" in frame and "success {" in frame:
                updates.append(frame)
            if "conversation_checkpoint_update {" in frame:
                state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
                for key in values(state, "todos"):
                    assert key in known or key in cache, (uid, "missing todo at checkpoint")
        assert state and len(values(state, "todos")) == 2
        if uid == "compact":
            assert "self_summary_count: 1" in state
        if uid in ("fresh", "update"):
            todos = [subprocess.check_output([*codec, "--decode=agent.v1.TodoItem"],
                                             input=cache[key]).decode() for key in values(state, "todos")]
            assert 'content: "Inspect fixture"' in todos[0] and "TODO_STATUS_COMPLETED" in todos[0]
            assert 'content: "Run checks"' in todos[1] and 'dependencies: "read"' in todos[1]
            assert ("TODO_STATUS_IN_PROGRESS" if uid == "fresh" else "TODO_STATUS_COMPLETED") in todos[1]
        if uid == "update":
            card, = updates
            before, after = card.split("success {", 1)
            statuses = lambda s: re.findall(r"status: TODO_STATUS_(\w+)", s)
            assert statuses(before) == ["COMPLETED", "IN_PROGRESS"]
            assert statuses(after) == ["COMPLETED", "COMPLETED"]
        elif uid != "seed":
            assert not updates
        print(mock.mode, uid, "confirmed todo blobs", len(set(values(state, "todos")) & cache.keys()),
              "model requests", len(mock.calls), flush=True)
        return state

    seed = run("seed", "Start checks")
    compact = run("compact", "/summarize", seed)
    mock.restart()
    fresh = run("fresh", "Report progress", direct=True)
    assert values(fresh, "todos") == values(compact, "todos")
    mock.restart()
    run("update", "Finish checks")
    assert len(mock.calls) == 6


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"]}, Provider, exercise)
