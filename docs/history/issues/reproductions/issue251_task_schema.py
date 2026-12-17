"""Check the actual Task contract, directory updates and dispatch on three adapters."""
from contextlib import closing
import json
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue110_tool_text import MESSAGES, stream
from issue244_live_role import Provider
from issue251_readonly import respond


class Tasks(Provider):
    def reply_frames(self, reply):
        if self.path != MESSAGES:
            yield reply
            return
        task = self.tools[len(self.server.calls) - 1]
        if not task:
            yield from stream(MESSAGES, 3, True)
            return
        uid, name, arguments = task
        for frame in stream(MESSAGES, 1, True):
            if frame["type"] == "content_block_start":
                frame["content_block"].update(name=name, id=uid)
            if frame["type"] == "content_block_delta":
                frame["delta"]["partial_json"] = json.dumps(arguments)
            yield frame


def history(call, key):
    if key == "input" or "system" not in call:
        return call[key]
    # Anthropic joins adjacent user messages and moves the ephemeral cache
    # marker to the latest user block after each tool result.
    blocks = []
    for message in call[key]:
        for source in message["content"]:
            block = source.copy()
            marker = block.pop("cache_control", None)
            assert marker is None or marker == {"type": "ephemeral"}
            blocks.append((message["role"], block))
    return blocks


def exercise(port, codec, mock, db, env):
    if mock.endpoint == MESSAGES:
        with closing(sqlite3.connect(db.as_uri() + "?mode=rw", uri=True)) as conn, conn:
            conn.execute("UPDATE model_configs SET model_type='anthropic', openai_endpoint='/v1/chat/completions'")
    mock.tools = []
    key = "input" if mock.endpoint == RESPONSES else "messages"
    for index, name in enumerate(("My-Inspector", "my-inspector", "My-Inspector", None)):
        uid = "stage_" + str(index)
        readonly = name == "My-Inspector"
        context = "request_context {custom_subagents_info_complete:true "
        if name:
            permission = "READONLY" if readonly else "DEFAULT"
            context += ('custom_subagents {name:' + json.dumps(name) + ' prompt:"PRIVATE_ROLE" '
                        'description:"Review code" permission_mode:CUSTOM_SUBAGENT_PERMISSION_MODE_'
                        + permission + '}')
        context += "}"
        role = name or "generalPurpose"
        mock.tools.extend([(uid, "Task", dict(description="Review", prompt="Review changes",
                                                subagent_type=role)), None])
        request = ('run_request {conversation_id:"custom" requested_model {model_id:"test-model"} '
                   'action {user_message_action {user_message {text:"Review" message_id:"' + uid +
                   '" mode:AGENT_MODE_AGENT} ' + context + '}}}')
        dispatched = []
        for frame, append in frames(port, uid, codec, request):
            if "exec_server_message {" not in frame:
                continue
            assert "subagent_args {" in frame and 'subagent_type: "' + role + '"' in frame
            dispatched.append("readonly: true" in frame)
            respond(frame, append, 'subagent_result {success {agent_id:"child_' + uid +
                    '" final_message:"Done"}}')
        assert dispatched == [readonly], dispatched
        assert len(mock.calls) == (index + 1) * 2
        before, after = mock.calls[-2:]
        for call in (before, after):
            assert "PRIVATE_ROLE" not in json.dumps(call)
            for field in ("tools", "system", "instructions"):
                assert call.get(field) == mock.calls[0].get(field)
        task, = [f.get("function", f) for f in before["tools"]
                 if f.get("function", f).get("name") == "Task"]
        prop = task.get("parameters", task.get("input_schema"))["properties"]["subagent_type"]
        assert prop["type"] == "string" and "enum" not in prop and "<subagents>" in prop["description"], prop
        previous = history(mock.calls[-3], key) if index else []
        initial = history(before, key)
        assert initial[:len(previous)] == previous
        assert history(after, key)[:len(initial)] == initial
        update = json.dumps(initial[len(previous):])
        assert update.count("<subagents>") == update.count("</subagents>") == 1
        for candidate in ("My-Inspector", "my-inspector"):
            assert (candidate in update) == (candidate == name)
        print(mock.mode, index, role, dispatched, flush=True)
        if index == 1:
            mock.restart()


if __name__ == "__main__":
    run_cases({CHAT: ["chat"], RESPONSES: ["responses"], MESSAGES: ["messages"]}, Tasks, exercise)
