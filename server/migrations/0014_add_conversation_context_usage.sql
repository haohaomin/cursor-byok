-- Runtime estimates must survive independently of disposable call statistics.
-- Historical usage has no request provenance and is deliberately not imported.
CREATE TABLE conversation_context_usage (
    conversation_id TEXT PRIMARY KEY NOT NULL,
    context_input_tokens INTEGER NOT NULL CHECK (context_input_tokens >= 0),
    message_count INTEGER NOT NULL CHECK (message_count >= 0),
    request_digest BLOB NOT NULL CHECK (length(request_digest) = 32),
    FOREIGN KEY (conversation_id) REFERENCES conversations(conversation_id) ON DELETE CASCADE
);
