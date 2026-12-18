-- A native tool card can commit without a file change. Keep the original
-- ownership boundary and references to the exact round and call.
CREATE TABLE cursor_tool_completions (
    round_id TEXT NOT NULL,
    call_id TEXT NOT NULL,
    request_id TEXT NOT NULL CHECK (length(request_id) > 0),
    tool_call BLOB NOT NULL,
    user_message BLOB NOT NULL,
    leading_steps BLOB NOT NULL,
    file_change TEXT,
    PRIMARY KEY (round_id, call_id),
    FOREIGN KEY (round_id, call_id) REFERENCES tool_round_calls(round_id, call_id) ON DELETE CASCADE
);

INSERT INTO cursor_tool_completions
    (round_id, call_id, request_id, tool_call, user_message, leading_steps, file_change)
SELECT round_id, call_id, request_id, tool_call, user_message, X'', file_change
FROM cursor_edit_completions;

DROP TABLE cursor_edit_completions;
