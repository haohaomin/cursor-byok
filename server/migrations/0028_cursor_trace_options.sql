-- NULL duplex means no opening Run has been recorded. Keep explicit Fast
-- off distinct from a missing option. No request content belongs here.
ALTER TABLE cursor_run_traces ADD COLUMN duplex INTEGER CHECK (duplex IN (0, 1));
ALTER TABLE cursor_run_traces ADD COLUMN reasoning_effort TEXT;
ALTER TABLE cursor_run_traces ADD COLUMN fast INTEGER CHECK (fast IN (0, 1));

-- Preserve the first recorded Run, skipping prewarm and response frames.
UPDATE cursor_run_traces AS t
SET (duplex, reasoning_effort, fast) = (
    SELECT CASE WHEN json_type(a.metadata_json, '$.duplex') = 'true' THEN 1 ELSE 0 END,
           CASE WHEN json_type(a.metadata_json, '$.reasoning_effort') = 'text'
                THEN json_extract(a.metadata_json, '$.reasoning_effort') END,
           CASE WHEN json_type(a.metadata_json, '$.fast') IN ('true', 'false')
                THEN json_extract(a.metadata_json, '$.fast') END
    FROM cursor_run_trace_artifacts AS a
    WHERE a.request_id = t.request_id AND a.source = 'cursor_client'
      AND a.artifact_type IN ('bidi_request', 'run_request')
      AND CASE WHEN json_valid(a.metadata_json)
               THEN json_extract(a.metadata_json, '$.message_type') = 'run_request' END
    ORDER BY a.seq LIMIT 1
);
