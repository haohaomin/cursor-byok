CREATE TABLE generated_images (
    image_id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL REFERENCES conversations(conversation_id) ON DELETE CASCADE,
    mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp')),
    data BLOB NOT NULL CHECK (length(data) BETWEEN 1 AND 16777216)
);

CREATE INDEX generated_images_conversation ON generated_images(conversation_id, image_id);
