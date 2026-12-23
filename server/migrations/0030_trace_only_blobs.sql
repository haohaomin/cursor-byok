-- Track disposable content separately so ownership can change without
-- rewriting a potentially large blob. Conversation writes remove the marker.
CREATE TABLE trace_only_blobs (
    blob_id BLOB PRIMARY KEY REFERENCES blobs(blob_id) ON DELETE CASCADE
) WITHOUT ROWID;

-- Retain the existing cleanup exclusions. Also keep blobs that predate
-- every recorded trace using them, even if an earlier KV log was cleared.
INSERT INTO trace_only_blobs(blob_id)
SELECT a.blob_id
FROM cursor_run_trace_artifacts a
JOIN cursor_run_traces t USING (request_id)
JOIN blobs b USING (blob_id)
GROUP BY a.blob_id
HAVING MAX(a.artifact_type IN ('blob_get', 'blob_set')) = 0
   AND b.created_at_ms >= MIN(t.received_at_ms)
EXCEPT SELECT parent_blob_id FROM blob_edges
EXCEPT SELECT child_blob_id FROM blob_edges;
