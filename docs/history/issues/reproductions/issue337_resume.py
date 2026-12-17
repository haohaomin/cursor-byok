"""Deliver ResumeAction and a queued message together after restarting the test service."""
from contextlib import closing
import json
import sqlite3

from cursor_loopback import CHAT, RESPONSES, frames, run_cases
from issue244_notifications import Mock, values
from issue337_replay import TEXT, USER, action, check_manager


def exercise(port, codec, mock, db, env):
    # Only the disposable loopback database has detailed logging enabled.
    with closing(sqlite3.connect(db.as_uri() + "?mode=rw", uri=True)) as conn, conn:
        assert conn.execute("UPDATE service_settings SET value_json = 'true' "
                            "WHERE setting_key = 'llm_detailed_logging'").rowcount == 1
    _, kind, source = mock.mode.split("-")
    fresh = kind == "fresh"
    base = 'run_request {conversation_id:"burst" requested_model {model_id:"test-model"} '
    first = base + action("user", "prior", USER)[0].replace("conversation_action", "action", 1) + "}"
    state = None
    for frame, _ in frames(port, "prior", codec, first):
        if "conversation_checkpoint_update {" in frame:
            state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
    assert len(mock.calls) == 1 and len(values(state, "turns")) == 1
    mock.restart()

    user_id = USER + ":new" if fresh else USER
    msg, receipt = action("user", "resume", user_id)
    resume = base + (state if source == "explicit" else "") + (
        ' action {resume_action {request_context {hooks_additional_context:"RESUME_ONLY_CONTEXT"}}}}')
    state, delivered, appended, events = None, [], [], []
    for frame, _ in frames(port, "resume", codec, resume, queued=(msg, msg)):
        if "context_injection_state {" in frame and "delivered {" in frame:
            delivered.append(values(frame, "injection_id")[0].decode())
            events.append(["contextInjectionState", delivered[-1]])
        if "user_message_appended {" in frame:
            appended.append(values(frame, "message_id")[0].decode())
            events.append(["userMessageAppended", appended[-1]])
        if "conversation_checkpoint_update {" in frame:
            state = frame.replace("conversation_checkpoint_update", "conversation_state", 1)
    check_manager(user_id, events)
    assert delivered == [receipt], delivered
    assert appended == [user_id], appended
    assert len(values(state, "turns")) == 1 + fresh
    key = "messages" if mock.endpoint == CHAT else "input"
    prior = mock.calls[0][key]
    history = mock.calls[-1][key]
    assert history[:len(prior)] == prior
    body = json.dumps(history)
    assert body.count("RESUME_ONLY_CONTEXT") == body.count("<resume>") == 1
    assert body.count(TEXT) == 1 + fresh
    assert len(mock.calls) == 2, len(mock.calls)
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
        rows = conn.execute("""SELECT metadata_json FROM cursor_run_trace_artifacts
            WHERE request_id='resume' AND artifact_type='bidi_request' ORDER BY seq LIMIT 4""")
        appends = [json.loads(row[0]) for row in rows]
        assert [(m["append_seqno"], m["message_type"]) for m in appends] == [
            (0, "client_heartbeat"), (1, "run_request"), (2, "conversation_action"), (3, "conversation_action")]
        assert all(m["accepted"] and m["route_outcome"] == "local" for m in appends)
        calls = conn.execute("""SELECT r.cursor_request_id, r.status, COUNT(c.call_id)
            FROM runs r LEFT JOIN llm_calls c ON c.run_id=r.run_id
            WHERE r.conversation_id='burst' GROUP BY r.run_id ORDER BY r.cursor_request_id""").fetchall()
        assert calls == [("prior", "completed", 1), ("resume", "completed", 1)], calls
    print(mock.mode, "one confirmation, turns", 1 + fresh, "two calls", flush=True)


if __name__ == "__main__":
    cases = [kind + "-" + src for kind in ("retry", "fresh") for src in ("explicit", "omitted")]
    run_cases({CHAT: ["chat-" + m for m in cases],
               RESPONSES: ["responses-" + m for m in cases]}, Mock, exercise)
