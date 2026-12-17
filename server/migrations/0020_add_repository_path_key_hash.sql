ALTER TABLE repository_indexes ADD COLUMN path_key_hash TEXT
    CHECK (path_key_hash IS NULL OR length(path_key_hash) = 64);
