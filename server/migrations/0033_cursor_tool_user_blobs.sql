-- A large user message belongs to the turn, not each individual tool card.
ALTER TABLE cursor_tool_completions ADD COLUMN user_message_blob_id BLOB
    REFERENCES blobs(blob_id)
    CHECK (user_message_blob_id IS NULL OR
           (length(user_message_blob_id) = 32 AND length(user_message) = 0));

-- Keep foreign key checks during trace cleanup off the tool card table.
CREATE INDEX cursor_tool_user_blob ON cursor_tool_completions(user_message_blob_id)
    WHERE user_message_blob_id IS NOT NULL;
