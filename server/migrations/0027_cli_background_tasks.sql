-- Only a successful CLI background Task receipt identifies a child. Keep the
-- terminal answer separate from the immutable tool card and model history.
ALTER TABLE cursor_tool_completions ADD COLUMN cli_agent_id TEXT
    CHECK (cli_agent_id IS NULL OR length(cli_agent_id) > 0);
ALTER TABLE cursor_tool_completions ADD COLUMN cli_answer TEXT;
ALTER TABLE cursor_tool_completions ADD COLUMN cli_finished INTEGER NOT NULL DEFAULT 0
    CHECK (cli_finished IN (0, 1) AND (cli_finished = 0 OR cli_agent_id IS NOT NULL)
           AND (cli_answer IS NULL OR cli_finished = 1));

CREATE INDEX cursor_cli_parent ON cursor_tool_completions(request_id, call_id, cli_agent_id)
    WHERE cli_agent_id IS NOT NULL;
