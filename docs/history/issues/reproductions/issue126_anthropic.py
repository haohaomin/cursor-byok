"""Reproduce missing Anthropic start-frame MCP arguments using synthetic tools only."""
from contextlib import closing
from http.server import BaseHTTPRequestHandler
import json
import secrets
import sqlite3

from cursor_loopback import run_cases
from issue110_tool_text import MESSAGES, stream
from issue126_mcp import Provider, VALID, exchange


def reply(mode, number):
    case = mode.split("-")[0]
    conflict = case in ("conflict","invalid")
    if number > 3 + int(conflict):
        yield from stream(MESSAGES,3,True)
        return
    call, name, args = Provider.tools[number-1 if number <= 2 else 4]
    initial, parts = {}, [json.dumps(args)]
    if number == 3:
        if case in ("inline","empty","duplicate","conflict","eof"):
            initial = args
        if case in ("inline","eof"):
            parts = []
        if case == "empty":
            parts = [""]
        if case == "duplicate":
            data = json.dumps(args, sort_keys=True, separators=(",",":"))
            parts = ["",data[:20],data[20:]]
        if case == "conflict":
            call = "wrong"
            initial = {**VALID,"arguments":{"query":"unrelated"}}
        if case == "invalid":
            call = "wrong"
            initial = ["not an input object"]
    yield {"type":"message_start","message":{"role":"assistant","content":[]}}
    yield {"type":"content_block_start","index":0,"content_block":{
        "type":"tool_use","id":call,"name":name,"input":initial}}
    for part in parts:
        yield {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":part}}
    if case != "eof" or number != 3:
        yield {"type":"content_block_stop","index":0}
    yield {"type":"message_delta","delta":{"stop_reason":"tool_use"}}
    if case != "eof" or number != 3:
        yield {"type":"message_stop"}


class Mock(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        assert self.path == MESSAGES
        self.server.calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        events = reply(self.server.mode, len(self.server.calls))
        body = "".join("data: " + json.dumps(e) + "\n\n" for e in events).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def exercise(port, codec, mock, db, env):
    with closing(sqlite3.connect(db.as_uri()+"?mode=rw",uri=True)) as conn,conn:
        conn.execute("UPDATE model_configs SET model_type='anthropic', openai_endpoint='/v1/chat/completions'")
    token = secrets.token_hex(12)
    exchange(port,codec,mock,"first",token)
    with closing(sqlite3.connect(db.as_uri()+"?mode=ro",uri=True)) as conn:
        rows = conn.execute("SELECT call_id,result_is_error FROM tool_round_calls ORDER BY rowid").fetchall()
        reasons = conn.execute("SELECT finish_reason FROM llm_calls ORDER BY provider_call_index").fetchall()
    retry = mock.mode.split("-")[0] in ("conflict","invalid")
    print(mock.mode, len(mock.calls), rows, reasons, flush=True)
    assert rows == [("auth",0),("discover",0),("corrected",0)]
    assert len(mock.calls) == (5 if retry else 4)
    if retry:
        assert mock.calls[2]["messages"] == mock.calls[3]["messages"]
    assert reasons == [("tool_use",)]*2 + ([(None,)] if retry else []) + [("tool_use",),("stop",)]
    last = [part for m in mock.calls[-1]["messages"] for part in m["content"] if isinstance(part,dict)]
    assert [p["input"] for p in last if p.get("id") == "corrected"] == [VALID]
    assert token in json.dumps(last) and "unrelated" not in json.dumps(last)


if __name__ == "__main__":
    modes = ["inline","empty","eof","duplicate","conflict","invalid","streamed"]
    run_cases({MESSAGES:[m+s for s in ("","-direct") for m in modes]},Mock,exercise)
