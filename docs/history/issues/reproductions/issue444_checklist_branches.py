"""Select pre-change and post-change checklists around two manual summaries."""
from contextlib import closing
import json
import sqlite3
from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_notifications import values, decode
from issue244_live_role import Provider


def exercise(port, codec, mock, db, env):
    mode = mock.mode.split("-")[-1]
    mock.tools = [None] * 24

    def run(key, prior="", text="", edit=None):
        if edit is not None:
            mock.tools[len(mock.calls)] = (key, "TodoWrite", edit)
        action = ('user_message_action {user_message {text:"' + text + '" message_id:"' + key +
                  '" mode:AGENT_MODE_AGENT}}') if text else "resume_action {}"
        request = ('run_request {conversation_id:"todo-branches" requested_model {model_id:"test-model"} '
                   'action {' + action + '} ' + prior + '}')
        state = ""
        for frame,_ in frames(port,key,codec,request):
            assert "exec_server_message {" not in frame
            if "conversation_checkpoint_update {" in frame:
                state = frame.replace("conversation_checkpoint_update","conversation_state",1)
        assert state
        return state

    def create(i):
        return dict(merge=False,todos=[dict(id="branch-"+i, content="Check "+i,
                                             status="pending", extra="IGNORE_EXTRA_DATA")])

    a = run("first",text="start",edit=create("A"))
    b = run("second",a,"replace",create("B"))
    mock.restart()
    selected = a if mode == "rollback" else b
    compacted = run("digest",selected,"/summarize")
    mock.restart()
    expected = "branch-A" if mode == "rollback" else "branch-B"
    if mode == "clear":
        change = dict(merge=False,todos=[])
    elif mode == "replace":
        change = create("C")
    else:
        status = "completed" if mode == "finish" else "in_progress"
        change = dict(merge=True,todos=[dict(id=expected,status=status)])
    updated = run("edit",compacted,"update",change)
    field = "messages" if mock.endpoint == CHAT else "input"
    before = json.dumps(mock.calls[-2][field])
    print(mock.mode, "before", [i for i in ("branch-A","branch-B") if i in before],flush=True)
    assert before.count(expected) == 1 and "IGNORE_EXTRA_DATA" not in before
    assert "branch-"+("B" if mode=="rollback" else "A") not in before
    assert "<todo_list>" in before
    final = run("digest2",updated,"/summarize")
    mock.restart()
    after = run("check")
    text = json.dumps(mock.calls[-1][field])
    with closing(sqlite3.connect(db.as_uri()+"?mode=ro",uri=True)) as conn:
        saved = [decode(conn,codec,"TodoItem",key) for key in values(after,"todos")]
        results = conn.execute("SELECT call_id,result_is_error FROM tool_round_calls ORDER BY rowid").fetchall()
    print(mock.mode, "after", [i for i in ("branch-A","branch-B","branch-C") if i in text],
          len(saved),results, flush=True)
    assert len(values(final,"summary_archives")) == len(values(after,"summary_archives")) == 2
    assert results == [("first",0),("second",0),("edit",0)]
    assert "IGNORE_EXTRA_DATA" not in text
    if mode in ("clear","finish"):
        assert "<todo_list>" not in text and "branch-" not in text
        assert (not saved if mode == "clear" else "TODO_STATUS_COMPLETED" in saved[0])
    else:
        latest = "branch-C" if mode == "replace" else expected
        assert text.count("branch-") == text.count(latest) == text.count("<todo_list>") == 1
        assert latest in saved[0]
        if mode != "replace":
            assert "in_progress" in text and "TODO_STATUS_IN_PROGRESS" in saved[0]


if __name__ == "__main__":
    cases = ["rollback","progress","finish","clear","replace"]
    run_cases({CHAT:["chat-"+m for m in cases], RESPONSES:["responses-"+m for m in cases]},Provider,exercise)
