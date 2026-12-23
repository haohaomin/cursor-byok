-- A background worker must be able to finish while its parent is awaiting it.
-- Only pending reports live here. Delivery moves them into canonical history.
CREATE TABLE cursor_cli_reports (
    sequence INTEGER PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(conversation_id),
    round_id TEXT NOT NULL,
    call_id TEXT NOT NULL,
    event_id TEXT NOT NULL UNIQUE CHECK (length(event_id) > 0),
    body TEXT NOT NULL CHECK (length(body) > 0),
    FOREIGN KEY (round_id, call_id) REFERENCES cursor_tool_completions(round_id, call_id) ON DELETE CASCADE
);

CREATE INDEX cursor_cli_reports_parent ON cursor_cli_reports(conversation_id);
CREATE INDEX cursor_cli_reports_task ON cursor_cli_reports(round_id, call_id);
