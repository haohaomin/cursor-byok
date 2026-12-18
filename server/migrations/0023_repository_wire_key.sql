-- Cursor may change separators or omit the leading dot between RPCs.
-- Preserve the original spelling for responses and use one key for lookups.
ALTER TABLE repository_files ADD COLUMN wire_key TEXT GENERATED ALWAYS AS (
    replace(CASE WHEN substr(wire_path, 1, 2) IN ('./', '.' || char(92))
                 THEN substr(wire_path, 3) ELSE wire_path END, char(92), '/')
) VIRTUAL;
CREATE INDEX repository_files_by_wire_key ON repository_files(repository_id, wire_key);
