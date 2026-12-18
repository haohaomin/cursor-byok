-- A summary starts a new model history. Its source remains part of the
-- execution history for deduplicating previously committed tools.
ALTER TABLE conversation_checkpoints ADD COLUMN compacted_from_checkpoint_id INTEGER
    REFERENCES conversation_checkpoints(checkpoint_id)
    CHECK (compacted_from_checkpoint_id < checkpoint_id);
