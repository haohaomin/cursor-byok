CREATE TABLE repository_indexes (
    id TEXT PRIMARY KEY NOT NULL,
    sync_id TEXT NOT NULL UNIQUE,
    root_hash TEXT NOT NULL DEFAULT '',
    pending_root_hash TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
    indexed_revision INTEGER NOT NULL DEFAULT -1,
    snapshot_json TEXT
);
CREATE TABLE repository_files (
    repository_id TEXT NOT NULL REFERENCES repository_indexes(id) ON DELETE CASCADE,
    wire_path TEXT NOT NULL CHECK (length(wire_path) > 0),
    source_path TEXT NOT NULL CHECK (length(source_path) > 0),
    content TEXT NOT NULL,
    hash TEXT NOT NULL,
    PRIMARY KEY (repository_id, wire_path),
    UNIQUE (repository_id, source_path)
);
