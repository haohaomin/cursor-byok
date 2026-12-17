"""Check #214 and #379 through BidiAppend, RunSSE, mock HTTP and a disposable SQLite DB."""
from contextlib import closing
from http.server import BaseHTTPRequestHandler
import json
import re
import sqlite3

from cursor_loopback import frames, run_cases

RESPONSES = "/v1/responses"
CHAT = "/v1/chat/completions"
CASES = {
    RESPONSES: ["snapshot", "stop", "truncated", "wrong-item", "corrected-item", "duplicate-item", "changed-kind", "corrected-kind"],
    CHAT: ["normal", "fragmented", "changed", "length", "content_filter", "unnamed", "late"],
}
TRUNCATED = "model stopped before completing"
ERRORS = {
    "truncated": TRUNCATED,
    "length": TRUNCATED,
    "unnamed": TRUNCATED,
    "content_filter": "filtered a tool call",
    "late": "after its finish reason",
    "changed": "changed tool identity",
    "wrong-item": "conflicting tool item_id",
    "duplicate-item": "conflicting tool item_id",
    "changed-kind": "changed output item type",
}


def arguments(number):
    if number == 1:
        return {"merge": False, "todos": [
            {"id": "first", "content": "First task", "status": "completed"},
            {"id": "second", "content": "Second task", "status": "pending"},
        ]}
    return {"merge": True, "todos": [{"id": "second", "status": "completed"}]}


def responses_reply(number, mode):
    if number >= 2 and mode in ("duplicate-item", "changed-kind", "corrected-kind"):
        if number == 2 or mode != "corrected-kind":
            item = {"type": "function_call", "id": "fc_dup", "call_id": "call_wrong",
                    "name": "TodoWrite", "arguments": json.dumps(arguments(2)), "status": "completed"}
            yield {"type": "response.output_item.done", "output_index": 0, "item": item}
            output = ([item, {**item, "call_id": "call_wrong_2"}] if mode == "duplicate-item"
                      else [{"type": "message", "role": "assistant", "content": []}])
            yield {"type": "response.completed", "response": {
                "id": "resp_invalid", "status": "completed", "output": output}}
            return
        number -= 1
        mode = "snapshot"
    if number >= 2 and mode in ("wrong-item", "corrected-item"):
        if number == 2 or mode == "wrong-item":
            item = {"type": "function_call", "id": "fc_a", "call_id": "call_wrong",
                    "name": "TodoWrite", "arguments": "", "status": "in_progress"}
            yield {"type": "response.output_item.added", "output_index": 0, "item": item}
            yield {"type": "response.function_call_arguments.delta", "output_index": 0,
                   "item_id": "fc_b", "delta": json.dumps(arguments(2))}
            yield {"type": "response.completed", "response": {
                "id": "resp_invalid", "status": "completed", "output": []}}
            return
        # The same model turn now receives a valid complete response.
        number -= 1
        mode = "snapshot"
    tool = {"type": "function_call", "id": f"fc_{number}", "call_id": f"call_{number}",
            "name": "TodoWrite", "arguments": json.dumps(arguments(number)), "status": "completed"}
    if number == 1:
        yield {"type": "response.output_item.done", "output_index": 0, "item": tool}
        output = [tool]
    else:
        text = "Working on second task" if number == 2 else "All checks complete"
        output = [{"type": "message", "role": "assistant",
                   "content": [{"type": "output_text", "text": text}]}]
        if number == 2:
            yield {"type": "response.output_text.delta", "output_index": 0, "delta": text}
            if mode == "snapshot":
                output.append(tool)
    if number == 2 and mode == "truncated":
        partial = {**tool, "status": "incomplete", "arguments": '{"merge":'}
        yield {"type": "response.output_item.done", "output_index": 1, "item": partial}
        yield {"type": "response.incomplete", "response": {
            "status": "incomplete", "incomplete_details": {"reason": "max_output_tokens"},
            "output": [*output, partial]}}
        return
    yield {"type": "response.completed",
           "response": {"id": f"resp_{number}", "status": "completed", "output": output}}


def chat_reply(number, mode):
    def chunk(delta, finish=None):
        return {"choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}

    if number == 3 and mode in ("normal", "fragmented"):
        yield chunk({"content": "All checks complete"}, "stop")
    else:
        if number > 1 and mode == "late":
            yield chunk({}, "stop")
        function = {"name": "TodoWrite", "arguments": json.dumps(arguments(number))}
        if number > 1 and mode == "unnamed":
            function = {"arguments": "{"}
        call = {"index": 0, "id": "call_1" if number == 1 else "call_2",
                "type": "function", "function": function}
        if mode == "fragmented":
            yield chunk({"tool_calls": [{"index": 0, "id": "call_",
                                         "function": {"name": "Todo", "arguments": ""}}]})
            if number == 1:
                call["id"] = "1"
                function["name"] = "Write"
        yield chunk({"tool_calls": [call]})
        if number > 1 and mode == "changed":
            yield chunk({"tool_calls": [{"index": 0, "id": "different"}]})
        if number > 1 and mode in ("content_filter", "length", "unnamed"):
            yield chunk({}, "length" if mode == "unnamed" else mode)
        yield chunk({}, "stop")
    yield {"choices": [], "usage": {"prompt_tokens": 21, "completion_tokens": 10, "total_tokens": 31}}


class Mock(BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path == self.server.endpoint
        self.server.calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        reply = responses_reply if self.path == RESPONSES else chat_reply
        frames = reply(len(self.server.calls), self.server.mode)
        body = "".join(f"data: {json.dumps(frame)}\n\n" for frame in frames).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def exercise(port, codec, mock, db, env):
    mode = mock.mode
    request = ('run_request {conversation_id:"' + mode + '" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Finish both tasks" '
               'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    turns, cards, final = 0, [], False
    for frame, _ in frames(port, mode, codec, request, ERRORS.get(mode)):
        if "update_todos_tool_call {" in frame and "success {" in frame:
            cards.append(re.findall(r"status: TODO_STATUS_(\w+)", frame.split("success {")[1]))
        turns += int("turn_ended {" in frame)
        final |= 'text: "All checks complete"' in frame
    assert turns == (0 if mode in ERRORS else 1)
    check(db, mock, cards, final)


def check(db, mock, cards, final):
    pending = ["COMPLETED", "PENDING"]
    completed_both = mock.mode in ("snapshot", "normal", "fragmented", "corrected-item", "corrected-kind")
    failed = mock.mode in ERRORS
    ids = ["call_1", "call_2"] if completed_both else ["call_1"]
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        reasons = [r[0] for r in conn.execute(
            "SELECT finish_reason FROM llm_calls ORDER BY provider_call_index")]
        tools = conn.execute(
            "SELECT call_id, name, status, result_is_error FROM tool_round_calls ORDER BY call_id"
        ).fetchall()
        assert conn.execute("SELECT status FROM runs").fetchall() == [("failed" if failed else "completed",)]
    print(mock.mode, reasons, tools, cards, "final", final)
    assert cards == ([pending, ["COMPLETED", "COMPLETED"]] if completed_both else [pending])
    assert final == completed_both
    assert tools == [(i, "TodoWrite", "completed", 0) for i in ids]
    if mock.mode in ("corrected-item", "corrected-kind"):
        assert reasons == ["tool_use", None, "tool_use", "stop"]
        assert mock.calls[1]["input"] == mock.calls[2]["input"]
    elif mock.mode in ("late", "changed", "wrong-item", "duplicate-item", "changed-kind"):
        # The malformed stream is retried eight times, never executing the bad call.
        assert reasons == ["tool_use"] + [None] * 9
    elif mock.mode == "content_filter":
        assert reasons == ["tool_use", None]
    else:
        assert reasons == ["tool_use"] * len(ids) + ["length" if failed else "stop"]
    assert len(mock.calls) == len(reasons)
    key = "input" if mock.endpoint == RESPONSES else "messages"
    for before, after in zip(mock.calls, mock.calls[1:]):
        assert after[key][:len(before[key])] == before[key]
    if mock.endpoint == CHAT:
        for request in mock.calls[1:]:
            messages = request["messages"]
            calls = [c["id"] for m in messages for c in m.get("tool_calls", [])]
            results = [m["tool_call_id"] for m in messages if m["role"] == "tool"]
            assert calls == results == ids[:len(calls)]
        assert calls == ids
        return
    for request in mock.calls:
        assert "call_wrong" not in json.dumps(request["input"])
    pairs = [(item["type"], item["call_id"]) for item in mock.calls[-1]["input"]
             if item.get("type") in ("function_call", "function_call_output")]
    assert pairs == [(kind, i) for i in ids for kind in ("function_call", "function_call_output")]


if __name__ == "__main__":
    run_cases(CASES, Mock, exercise)
