-- Foreign key checks during a history purge otherwise scan all checkpoints
-- for each parent and all trace artifacts for each candidate blob.
CREATE INDEX checkpoint_parent ON conversation_checkpoints(parent_checkpoint_id)
    WHERE parent_checkpoint_id IS NOT NULL;
CREATE INDEX checkpoint_compaction_source ON conversation_checkpoints(compacted_from_checkpoint_id)
    WHERE compacted_from_checkpoint_id IS NOT NULL;
CREATE INDEX trace_artifact_blob ON cursor_run_trace_artifacts(blob_id);
