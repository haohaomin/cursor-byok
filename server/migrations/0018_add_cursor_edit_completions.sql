CREATE TABLE cursor_edit_completions (
    round_id TEXT NOT NULL,
    call_id TEXT NOT NULL,
    request_id TEXT NOT NULL CHECK (length(request_id) > 0),
    tool_call BLOB NOT NULL,
    user_message BLOB NOT NULL,
    file_change TEXT NOT NULL,
    PRIMARY KEY (round_id, call_id),
    FOREIGN KEY (round_id, call_id) REFERENCES tool_round_calls(round_id, call_id) ON DELETE CASCADE
);

CREATE INDEX tool_round_calls_checkpoint ON tool_round_calls(committed_checkpoint_id);
