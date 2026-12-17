"""Test late stop reasons after an Anthropic truncation, through RunSSE and SQLite."""
from contextlib import closing
from http.server import BaseHTTPRequestHandler
import json
import sqlite3
from cursor_loopback import frames, run_cases
from issue110_tool_text import MESSAGES, stream

CASES = {
    "token": ["max_tokens"],
    "window": ["model_context_window_exceeded"],
    "token-stop": ["max_tokens", "end_turn"],
    "window-tool": ["model_context_window_exceeded", "tool_use"],
    "token-other": ["max_tokens", "stop_sequence"],
    "window-stop": ["model_context_window_exceeded", "end_turn"],
    "stop-token": ["end_turn", "max_tokens"],
    "token-usage": ["max_tokens", None],
    "refused": ["refusal", "end_turn"],
    "empty": ["tool_use"],
    "blank": ["tool_use"],
    "nameless": ["tool_use"],
    "refuseBlank": ["refusal"],
    "refuseMissing": ["refusal"],
    "broken": ["refusal"],
    "late": ["refusal"],
    "after": ["max_tokens"],
    "extra": ["tool_use"],
    "normal": ["tool_use"],
    "normal-usage": ["end_turn", None],
}


class Model(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        assert self.path == MESSAGES
        mock = self.server
        mock.calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        if len(mock.calls) == 1:
            case, ending = mock.mode.split("_")
            events = list(stream(MESSAGES,1,True))[:-2]
            if case in ("empty","blank"):
                events[1]["content_block"]["id"] = "" if case=="empty" else "    "
            if case == "nameless":
                events[1]["content_block"]["name"] = " "
            if case == "refuseBlank":
                events[1]["content_block"]["id"] = ""
            if case == "refuseMissing":
                del events[1]["content_block"]["id"]
            if case == "broken":
                events[2]["delta"]["partial_json"] = False
            if case in ("late","after","extra"):
                events.append(events[2])
            for reason in CASES[case]:
                events.append({"type":"message_delta", "delta":{"stop_reason":reason},
                               "usage":{"output_tokens":21}})
            if ending == "stop":
                events.append({"type":"message_stop"})
        else:
            events = list(stream(MESSAGES,3,True))
        body = "".join("data: " + json.dumps(e) + "\n\n" for e in events).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def exercise(port, codec, mock, db, env):
    with closing(sqlite3.connect(db.as_uri()+"?mode=rw",uri=True)) as conn,conn:
        conn.execute("UPDATE model_configs SET model_type='anthropic', openai_endpoint='/v1/chat/completions'")
    name = mock.mode.split("_")[0]
    normal = name.startswith("normal")
    corrected = name in ("empty","blank","nameless","extra")
    refused = "refusal" in CASES[name]
    error = None if normal or corrected else ("refused" if refused else "model stopped before completing")
    request = ('run_request {conversation_id:"stops" requested_model {model_id:"test-model"} '
               'action {user_message_action {user_message {text:"Start the list" '
               'message_id:"start" mode:AGENT_MODE_AGENT}}}}')
    cards, turns = 0, 0
    for frame,_ in frames(port, mock.mode, codec, request, error):
        assert "exec_server_message {" not in frame
        cards += int("update_todos_tool_call {" in frame and "success {" in frame)
        turns += int("turn_ended {" in frame)
    with closing(sqlite3.connect(db.as_uri()+"?mode=ro",uri=True)) as conn:
        reasons = [r[0] for r in conn.execute("SELECT finish_reason FROM llm_calls ORDER BY provider_call_index")]
        tools = conn.execute("SELECT name,result_is_error FROM tool_round_calls").fetchall()
        runs = conn.execute("SELECT status FROM runs").fetchall()
    print(mock.mode, "requests", len(mock.calls), "tools", tools, "cards", cards, reasons, runs, flush=True)
    if corrected:
        assert turns == 1 and cards == 0 and tools == [] and runs == [("completed",)]
        assert len(mock.calls) == 2 and reasons == [None, "stop"]
        assert mock.calls[0]["messages"] == mock.calls[1]["messages"]
        return
    assert turns == cards == int(normal)
    assert len(mock.calls) == (2 if normal else 1)
    assert tools == ([("TodoWrite",0)] if normal else [])
    assert runs == [("completed" if normal else "failed",)]
    assert reasons == (["tool_use","stop"] if normal else [None if refused else "length"])


if __name__ == "__main__":
    run_cases({MESSAGES:[c+"_"+ending for c in CASES for ending in ("stop","eof")]},Model,exercise)
