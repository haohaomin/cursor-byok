"""#379 argument completion boundaries with a real server and disposable TodoWrite state."""
import json
from http.server import BaseHTTPRequestHandler

from cursor_loopback import RESPONSES, run_cases
from issue214_379_todos import arguments, exercise, responses_reply


INVALID = ["empty", "changed-id", "late-delta", "longer", "late-complete", "blank", "missing"]
VALID = ["metadata", "duplicate", "added-late", "missing-item-arguments"]


def reply(number, case):
    if number != 2:
        yield from responses_reply(number - int(number > 2 and case in INVALID), "snapshot")
        return
    args = json.dumps(arguments(2))
    item = {"type": "function_call", "id": "fc_two", "name": "TodoWrite",
            "call_id": "call_wrong" if case in INVALID else "call_2",
            "arguments": args, "status": "completed"}
    done = {"type": "response.function_call_arguments.done", "output_index": 0,
            "item_id": item["id"], "arguments": args}
    added = {"type": "response.output_item.added", "output_index": 0,
             "item": {**item, "status": "in_progress"}}
    output = [item]
    if case in ("empty", "changed-id", "blank", "missing"):
        yield added
        done["arguments"] = " " if case == "blank" else ""
        if case == "changed-id":
            done["item_id"] = "fc_other"
        if case == "missing":
            del done["arguments"]
        yield done
        output = []
    elif case in ("longer", "late-delta", "late-complete"):
        if case == "late-complete":
            yield {**added, "item": {**added["item"], "arguments": ""}}
        yield {**done, "arguments": args[:-1]}
        if case != "longer":
            yield {"type": "response.function_call_arguments.delta", "output_index": 0,
                   "item_id": item["id"], "delta": args[-1]}
    else:
        yield done
        if case == "added-late":
            yield {**added, "item": {**added["item"], "arguments": ""}}
        elif case == "duplicate":
            yield done
            yield {"type": "response.output_item.done", "output_index": 0, "item": item}
        elif case == "missing-item-arguments":
            del item["arguments"]
    yield {"type": "response.completed", "response": {
        "id": "resp_two", "status": "completed", "output": output}}


class Mock(BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path == RESPONSES
        self.server.calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        events = reply(len(self.server.calls), self.server.scenario)
        body = "".join(f"data: {json.dumps(frame)}\n\n" for frame in events).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def check(port, codec, mock, db, env):
    mock.scenario = mock.mode
    # Reuse the existing assertions for retry vs direct success, including history and cards.
    mock.mode = "corrected-item" if mock.scenario in INVALID else "snapshot"
    print(mock.scenario, flush=True)
    exercise(port, codec, mock, db, env)


if __name__ == "__main__":
    run_cases({RESPONSES: INVALID + VALID}, Mock, check)
