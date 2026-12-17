"""A delayed completion may extend its own branch, never a same-text sibling."""
from hashlib import sha256
import json

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_notifications import Mock, batch, values


def quoted(data):
    return '"' + "".join(f"\\{b:03o}" for b in data) + '"'


def exercise(port, codec, mock, db, env):
    _, prefix, branch = mock.mode.split("-")
    prefix = "request-context" if prefix == "context" else "runtime"

    def notify(thread, identity):
        roots = [{"role": "system", "content": "Fixture"},
                 {"role": "user", "id": f"{prefix}:{identity}", "content": "SAME_INPUT"},
                 {"role": "assistant", "content": [{"type": "text", "text": "SHARED_REPLY"}]}]
        blobs = [json.dumps(r).encode() for r in roots]
        keys = [sha256(data).digest() for data in blobs]
        cached = "".join(f"pre_fetched_blobs {{id:{quoted(k)} value:{quoted(v)}}}"
                         for k, v in zip(keys, blobs))
        state = "conversation_state {" + "".join("root_prompt_messages_json:" + quoted(k) for k in keys) + "}"
        request = batch([thread]).replace("action {background_task", cached + state + "action {background_task")
        output = [frame for frame, _ in frames(port, thread, codec, request)]
        assert sum("turn_ended {" in frame for frame in output) == 1
        checkpoint = [f for f in output if "conversation_checkpoint_update {" in f][-1]
        return keys, checkpoint

    notify("first", "a")
    mock.restart()
    keys, checkpoint = notify("next", branch)
    assert len(mock.calls) == 2
    key = "messages" if mock.endpoint == CHAT else "input"
    first, last = (call[key] for call in mock.calls)
    history = json.dumps(last)
    assert history.count("SAME_INPUT") == history.count("SHARED_REPLY") == 1
    assert history.count("thread_id: next") == 1
    same = branch == "a"
    print(mock.mode, "previous reply", history.count("Reply 1"), "turns", len(values(checkpoint, "turns")), flush=True)
    assert history.count("Reply 1") == history.count("thread_id: first") == int(same)
    assert len(values(checkpoint, "turns")) == 1 + int(same)
    assert values(checkpoint, "root_prompt_messages_json")[1:3] == keys[1:]
    if same:
        assert last[:len(first)] == first


if __name__ == "__main__":
    cases = ["runtime-b", "runtime-a", "context-b", "context-a"]
    run_cases({CHAT: ["chat-" + case for case in cases],
               RESPONSES: ["responses-" + case for case in cases]}, Mock, exercise)
