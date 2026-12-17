"""Check MCP discovery, correction and per-Run isolation on both local transports."""
import json
import re
import secrets

from cursor_loopback import CHAT, RESPONSES, ToolModel, frames, run_cases, tool_history
from pr493_run import direct_frames


TARGET = {"server": "repo", "toolName": "lookup"}
VALID = {**TARGET, "arguments": {"query": "status", "filter": {"active": True}}}


class Provider(ToolModel):
    tools = [
        ("auth", "CallMcpTool", {"server": "repo", "toolName": "mcp_auth", "arguments": {}}),
        ("discover", "GetMcpTools", {"server": "repo"}),
        ("malformed", "CallMcpTool", {**TARGET, "arguments": '{"query":"status"}'}),
        ("missing", "CallMcpTool", TARGET),
        ("corrected", "CallMcpTool", VALID),
        None,
        ("fresh", "CallMcpTool", VALID),
        None,
        ("restart", "CallMcpTool", VALID),
        None,
    ]

    def reply_frames(self, reply):
        if self.server.mode.startswith("added"):
            response = reply["response"]
            item, = response["output"]
            if item.get("call_id") == "corrected":
                response["output"] = []
                args = item["arguments"]
                cut = len(args) // 2 if self.server.mode.startswith("added-prefix") else len(args)
                yield {"type": "response.output_item.added", "output_index": 0,
                       "item": {**item, "arguments": args[:cut], "status": "in_progress"}}
                if cut < len(args):
                    yield {"type": "response.function_call_arguments.delta", "output_index": 0,
                           "item_id": item["id"], "delta": args[cut:]}
        yield reply


def exchange(port, codec, mock, uid, token):
    initial = ('run_request {conversation_id:"mcp" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"' + uid + '" message_id:"' + uid +
               '" mode:AGENT_MODE_AGENT} request_context {supports_mcp_auth:true mcp_meta_tool_options {enabled:true}}}}}')
    transport = direct_frames if mock.mode.endswith("direct") else frames
    executions = []
    authenticated = False
    for frame, send in transport(port, uid, codec, initial):
        if "interaction_query {" in frame:
            assert uid == "first" and not authenticated and not executions
            assert "mcp_auth_request_query {" in frame and 'server_identifier: "repo"' in frame
            number = re.search(r"\bid: (\d+)", frame)[1]
            send('interaction_response {id:' + number + ' mcp_auth_request_response {approved {}}}')
            authenticated = True
        if "exec_server_message {" not in frame:
            continue
        number = re.search(r"\bid: (\d+)", frame)[1]
        call = re.search(r'\bexec_id: "([^"]*)"', frame)[1]
        executions.append(call)
        assert uid == "first" and authenticated, (uid, call)
        if call == "discover":
            assert 'mcp_state_exec_args {' in frame and 'server_identifiers: "repo"' in frame
            reply = ('mcp_state_exec_result {success {servers {server_identifier:"repo" '
                     'server_name:"Display" tools {name:"native_lookup" provider_identifier:"Repo" '
                     'tool_name:"lookup" description:"Project status" '
                     'input_schema_json:"{\\"type\\":\\"object\\",\\"required\\":[\\"query\\"]}"}}}}')
        else:
            assert call == "corrected", call
            assert all(field in frame for field in (
                'mcp_args {', 'name: "native_lookup"', 'provider_identifier: "Repo"',
                'key: "query"', 'string_value: "status"', 'key: "active"', 'bool_value: true'))
            reply = 'mcp_result {success {content {text {text:"' + token + '"}}}}'
        send(f'exec_client_message {{id:{number} exec_id:"{call}" {reply}}}')
    assert executions == (["discover", "corrected"] if uid == "first" else []), executions


def exercise(port, codec, mock, db, env):
    token = secrets.token_hex(16)
    exchange(port, codec, mock, "first", token)
    exchange(port, codec, mock, "fresh", token)
    mock.restart()
    exchange(port, codec, mock, "restart", token)
    assert len(mock.calls) == 10
    assert all(c["tools"] == mock.calls[0]["tools"] for c in mock.calls)
    seen, saved = tool_history(mock, db, ("completed",) * 3)
    assert [r[0] for r in seen] == ["auth", "discover", "malformed", "missing", "corrected", "fresh", "restart"]
    assert [r[2] for r in saved] == [0, 0, 1, 1, 0, 1, 1]
    results = dict(seen)
    assert json.loads(results["discover"])["tools"][0]["inputSchema"]["required"] == ["query"]
    assert "JSON object" in results["malformed"] and "require query" in results["missing"]
    assert results["corrected"] == token
    assert all("descriptor not found" in results[name] for name in ("fresh", "restart"))
    print(mock.mode, "3 runs, 10 requests, 1 auth, 1 discovery, 1 execution, 4 local errors", flush=True)


if __name__ == "__main__":
    run_cases({CHAT: ["chat", "chat-direct"], RESPONSES: [
        "responses", "responses-direct", "added", "added-direct", "added-prefix", "added-prefix-direct"]},
              Provider, exercise)
