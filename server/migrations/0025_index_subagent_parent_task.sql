CREATE INDEX runs_parent_task
ON runs(parent_run_id, parent_tool_call_id, conversation_id)
WHERE run_kind = 'subagent';
