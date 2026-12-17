"""Compare multipart review text in Connect, stored turns and the next Responses request."""
from contextlib import closing
import json
import re
import sqlite3

from cursor_loopback import RESPONSES, ToolModel, frames, run_cases, tool_history
from issue244_notifications import decode, values


class Review(ToolModel):
    tools = [("read-review", "Read", {"path": "/client/plan.md"}), None, None]

    def do_POST(self):
        if len(self.server.calls) != 1:
            return super().do_POST()
        self.server.calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))

        def delta(i, text):
            return dict(type="response.output_text.delta", output_index=0, content_index=i, delta=text)

        def done(i, text):
            return dict(type="response.output_text.done", output_index=0, content_index=i, text=text)

        parts = ["甲一", "乙二"]
        item = dict(type="message", role="assistant", status="completed",
                    content=[dict(type="output_text", text=text) for text in parts])
        snapshot = dict(type="response.output_item.done", output_index=0, item=item)
        mode = self.server.mode
        output = []
        if mode == "interleaved":
            events = [delta(0, "甲"), delta(1, "乙"), snapshot, done(0, "甲一")]
            output = [item]
        elif mode == "same":
            events = [done(0, "ok"), done(1, "ok"), done(1, "ok")]
        elif mode == "unindexed":
            events = [dict(type="response.output_text.delta", delta="甲一乙"), snapshot]
            output = [item]
        else:
            events = [done(0, "第一段。"), delta(1, "审"), done(1, "审阅通过。"), done(1, "审阅通过。")]
        events.append(dict(type="response.completed", response=dict(id="resp_review", status="completed",
                                                                    output=output)))
        body = "".join("data: " + json.dumps(event) + "\n\n" for event in events).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def exercise(port, codec, mock, db, env):
    expected = {"done": "第一段。审阅通过。", "interleaved": "甲乙一二", "same": "okok",
                "unindexed": "甲一乙二"}[mock.mode]
    reads = 0
    for uid, answer in [("review", expected), ("follow", "Done")]:
        request = ('run_request {conversation_id:"review" requested_model {model_id:"test-model"} '
                   'action {user_message_action {user_message {text:"' + uid + '" message_id:"' + uid +
                   '" mode:AGENT_MODE_AGENT}}}}')
        deltas, turns = [], []
        for frame, append in frames(port, uid, codec, request):
            if "exec_server_message {" in frame:
                assert "read_args {" in frame and uid == "review" and "/client/plan.md" in frame
                reads += 1
                number = re.search(r"\bid: (\d+)", frame)[1]
                exec_id = re.search(r'\bexec_id: ("[^"]*")', frame)[1]
                append("exec_client_message {id:" + number + " exec_id:" + exec_id +
                       ' read_result {success {path:"/client/plan.md" content:"sample"}}}')
            if "text_delta {" in frame:
                deltas.append(values(frame, "text")[0].decode())
            if "conversation_checkpoint_update {" in frame:
                turns = values(frame, "turns")
        assert "".join(deltas) == answer, (mock.mode, deltas)
        if uid == "review":
            mock.restart()
    assert reads == 1 and len(turns) == 2 and len(mock.calls) == 3
    seen, _ = tool_history(mock, db, ("completed", "completed"))
    assert seen == [("read-review", "sample")]
    history = [part["text"] for item in mock.calls[-1]["input"] if item.get("role") == "assistant"
               for part in item["content"] if part.get("type") == "output_text"]
    assert history == [expected], history
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        turn = decode(conn, codec, "ConversationTurnStructure", turns[0])
        steps = [decode(conn, codec, "ConversationStep", key) for key in values(turn, "steps")]
        texts = [values(step, "text")[0].decode() for step in steps if "assistant_message {" in step]
        assert "".join(texts) == expected, texts
    print(mock.mode, "one Read, live text, checkpoint and follow-up agree", flush=True)


if __name__ == "__main__":
    run_cases({RESPONSES: ["done", "same", "interleaved", "unindexed"]}, Review, exercise)
