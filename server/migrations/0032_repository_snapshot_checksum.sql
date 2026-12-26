-- Older indexes have no checksum. Their uploaded sources are authoritative.
ALTER TABLE repository_indexes ADD COLUMN snapshot_checksum BLOB
    CHECK (snapshot_checksum IS NULL OR
           (typeof(snapshot_checksum) = 'blob' AND length(snapshot_checksum) = 32));
