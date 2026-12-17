-- A worker may share its parent tool call across several distinct tasks.
-- Store only ordering facts, including for status-only notifications.
CREATE TABLE cursor_worker_tasks (
    conversation_id TEXT NOT NULL REFERENCES conversations(conversation_id) ON DELETE CASCADE,
    task_key TEXT NOT NULL CHECK (length(task_key) > 0),
    finished INTEGER NOT NULL CHECK (finished IN (0, 1)),
    latest_question_ms INTEGER CHECK (latest_question_ms >= 0),
    PRIMARY KEY (conversation_id, task_key)
);
