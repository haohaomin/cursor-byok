"""Read timing and counters for one Cursor request, without exporting its contents."""

import argparse
import json
import sqlite3
from contextlib import closing
from pathlib import Path


def report(path, request_id):
    uri = path.expanduser().resolve(strict=True).as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        trace = db.execute("""
            WITH trace AS (
                SELECT route, duplex,
                       CASE WHEN status IN ('running','completed','error') THEN status END AS status,
                       CASE WHEN typeof(http_status) = 'integer' THEN http_status END AS http_status,
                       CASE WHEN typeof(received_at_ms) = 'integer' THEN received_at_ms END AS received_at_ms,
                       CASE WHEN typeof(response_event_count) = 'integer'
                            THEN response_event_count END AS response_event_count,
                       first_response_at_ms, finished_at_ms,
                       status = 'error' AND error_message =
                           'Interrupted trace closed by conversation cleanup' AS sealed
                FROM cursor_run_traces WHERE request_id = ?
            )
            SELECT route, duplex, status, http_status, received_at_ms, response_event_count,
                   first_response_at_ms - received_at_ms AS first_response_ms,
                   finished_at_ms - received_at_ms AS finished_ms, sealed
            FROM trace
        """, (request_id,)).fetchone()
        if trace is None:
            return None

        # The trace worker timestamps artifacts when storing them, potentially
        # after a later network event. These are offsets, not packet timings.
        inputs = db.execute("""
            SELECT artifact_type, count(*), min(created_at_ms) - ?, max(created_at_ms) - ?
            FROM cursor_run_trace_artifacts
            WHERE request_id = ? AND source = 'cursor_client'
              AND artifact_type IN ('run_request', 'bidi_request', 'run_sse_request')
            GROUP BY artifact_type
        """, (trace["received_at_ms"], trace["received_at_ms"], request_id))
        result = dict(trace)
        result["inputs"] = {
            kind: dict(count=count, first_ms=first, last_ms=last)
            for kind, count, first, last in inputs
        }
        result["calls"] = None
        if result.pop("sealed"):
            # Cleanup closes the trace for future writes. The original end
            # time and the deleted Run links cannot be reconstructed.
            result["finished_ms"] = None
            return result
        if trace["route"] == "local_byok" and trace["received_at_ms"] is not None:
            result["calls"] = local_calls(db, request_id)
        return result


def local_calls(db, request_id):
    # Match the conversation isolation of Store::cursor_trace_for_run. The same
    # transport may own several runs, while its ID can be reused after close.
    ambiguous = db.execute("""
        SELECT count(DISTINCT conversation_id) > 1 FROM (
            SELECT conversation_id FROM cursor_run_traces WHERE request_id = :id
            UNION ALL SELECT conversation_id FROM runs WHERE cursor_request_id = :id
            UNION ALL SELECT json_extract(metadata_json, '$.conversation_id')
            FROM cursor_run_trace_artifacts WHERE request_id = :id AND source = 'cursor_client'
        )
    """, {"id": request_id}).fetchone()[0]
    if ambiguous:
        return None

    calls = db.execute("""
        SELECT c.request_started_at_ms - t.received_at_ms AS started_ms,
               c.response_headers_at_ms - t.received_at_ms AS headers_ms,
               c.first_valid_response_at_ms - t.received_at_ms AS first_valid_ms,
               c.first_text_at_ms - t.received_at_ms AS first_text_ms,
               c.finished_at_ms - t.received_at_ms AS finished_ms,
               CASE WHEN typeof(c.http_status) = 'integer' THEN c.http_status END AS http_status
        FROM cursor_run_traces t
        JOIN runs r ON r.cursor_request_id = t.request_id
        JOIN llm_calls c ON c.run_id = r.run_id AND c.conversation_id = r.conversation_id
        WHERE t.request_id = ? AND r.updated_at_ms >= t.received_at_ms
          AND (t.finished_at_ms IS NULL OR r.created_at_ms <= t.finished_at_ms)
        ORDER BY c.created_at_ms, c.provider_call_index, c.call_id
    """, (request_id,))
    return [dict(row) for row in calls]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("request_id")
    args = parser.parse_args()
    try:
        result = report(args.database, args.request_id)
    except (OSError, sqlite3.Error) as exc:
        parser.exit(1, f"{exc}\n")
    if result is None:
        parser.exit(1, "No trace found. Check the request ID and detailed logging.\n")
    print(json.dumps(result, indent=2))
