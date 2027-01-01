import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from request_timing import report


class RequestTimingTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "测试 #1%20.db"
        with closing(sqlite3.connect(self.path)) as db:
            migrations = Path(__file__).resolve().parents[1] / "server/migrations"
            for sql in sorted(migrations.glob("*.sql")):
                db.executescript(sql.read_text(encoding="utf-8"))
            db.executescript("""
                INSERT INTO conversations (conversation_id, updated_at_ms)
                VALUES ('private-chat', 1000), ('other', 1000);
                INSERT INTO conversation_checkpoints
                (checkpoint_id, conversation_id, state_digest, created_at_ms)
                VALUES (1, 'private-chat', zeroblob(32), 1000);
                INSERT INTO blobs (blob_id, data, created_at_ms)
                VALUES (zeroblob(32), X'00', 1000);
            """)
            db.execute("""
                INSERT INTO cursor_run_traces
                (request_id, conversation_id, route, status, duplex, received_at_ms,
                 first_response_at_ms, finished_at_ms, error_message)
                VALUES ('private-id', 'private-chat', 'local_byok', 'completed',
                        0, 1000, 1010, 1500, 'private-error')
            """)
            for seq, kind in enumerate(["bidi_request", "run_sse_request", "bidi_request", "private"]):
                db.execute("""
                    INSERT INTO cursor_run_trace_artifacts
                    (request_id, seq, artifact_type, source, blob_id, metadata_json, created_at_ms)
                    VALUES ('private-id', ?, ?, 'cursor_client', zeroblob(32), ?, ?)
                """, (seq, kind, '{"conversation_id":"private-chat","extra":"private"}', 1002 + seq))
            for n, start in enumerate([1004, 1200, 1600]):
                db.execute("""
                    INSERT INTO runs
                    (run_id, conversation_id, cursor_request_id, base_checkpoint_id,
                     head_checkpoint_id, run_kind, status, created_at_ms, updated_at_ms)
                    VALUES (?, 'private-chat', 'private-id', 1, 1,
                            'root', 'completed', ?, ?)
                """, (str(n), start, start + 100))
                db.execute("""
                    INSERT INTO llm_calls
                    (call_id, run_id, conversation_id, provider_call_index, provider_type,
                     provider_url, request_type, request_url, model_id, display_name,
                     status, created_at_ms, request_started_at_ms, response_headers_at_ms,
                     http_status, message_count, tool_count, detailed)
                    VALUES (?, ?, 'private-chat', 0, 'private', 'private-url', 'private',
                            'private', 'private', 'private', 'completed', ?, ?, ?, 200, 1, 0, 1)
                """, (str(n), str(n), start, start + 1, start + 20))
            db.commit()

    def test_only_timing_and_counters_from_this_request(self):
        before = self.path.read_bytes()
        data = report(self.path, "private-id")
        self.assertEqual(self.path.read_bytes(), before)
        self.assertNotIn("private", json.dumps(data))
        self.assertEqual(data["first_response_ms"], 10)
        self.assertEqual(data["finished_ms"], 500)
        self.assertEqual(data["inputs"]["bidi_request"], dict(count=2, first_ms=2, last_ms=4))
        self.assertEqual(data["inputs"]["run_sse_request"]["first_ms"], 3)
        self.assertEqual([c["started_ms"] for c in data["calls"]], [5, 201])
        self.assertIsNone(data["calls"][0]["first_text_ms"])
        self.assertIsNone(report(self.path, "unknown"))
        with self.assertRaises(FileNotFoundError):
            report(self.path.with_suffix(".missing"), "private-id")

    def test_cleanup_time_is_not_an_interrupted_requests_duration(self):
        with closing(sqlite3.connect(self.path)) as db:
            db.execute("""
                UPDATE cursor_run_traces SET status='error', finished_at_ms=86401000,
                    error_message='Interrupted trace closed by conversation cleanup'
            """)
            db.commit()
        data = report(self.path, "private-id")
        self.assertEqual(data["status"], "error")
        self.assertEqual(data["first_response_ms"], 10)
        self.assertIsNone(data["finished_ms"])
        self.assertIsNone(data["calls"])
        self.assertNotIn("error_message", data)

    def test_conflicting_or_official_trace_never_claims_local_calls(self):
        with closing(sqlite3.connect(self.path)) as db:
            for change in [
                "UPDATE cursor_run_trace_artifacts SET metadata_json = '{\"conversation_id\":\"other\"}'",
                "UPDATE runs SET conversation_id = 'other' WHERE run_id = '0'",
                "UPDATE cursor_run_traces SET route = 'cursor_official'",
            ]:
                db.execute(change)
                db.commit()
                self.assertIsNone(report(self.path, "private-id")["calls"])
                db.execute("UPDATE cursor_run_trace_artifacts SET metadata_json = '{}'")
                db.execute("UPDATE runs SET conversation_id = 'private-chat'")
                db.commit()

    def test_cli_reads_committed_wal_and_reports_missing_request(self):
        def run(request_id):
            return subprocess.run(
                [sys.executable, "-B", str(Path(__file__).with_name("request_timing.py")),
                 str(self.path), request_id],
                capture_output=True, text=True,
            )

        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("PRAGMA journal_mode=WAL").fetchone()[0], "wal")
            db.execute("UPDATE cursor_run_traces SET status = 'error'")
            db.commit()
            db.execute("UPDATE cursor_run_traces SET status = 'running'")
            found = run("private-id")
            self.assertEqual(found.returncode, 0, found.stderr)
            self.assertEqual(json.loads(found.stdout)["status"], "error")
            self.assertNotIn("private", found.stdout)
            missing = run("private-missing")
            self.assertEqual(missing.returncode, 1)
            self.assertEqual(missing.stdout, "")
            self.assertIn("No trace found", missing.stderr)
            self.assertNotIn("private", missing.stderr)

    def test_unknown_status_and_invalid_numbers_do_not_expose_text(self):
        with closing(sqlite3.connect(self.path)) as db:
            db.executescript("""
                UPDATE cursor_run_traces SET status = 'private-status',
                    response_event_count = 'private-count', http_status = 'private-status',
                    received_at_ms = 'private-time';
                UPDATE llm_calls SET http_status = 'private-call-status';
            """)
            data = report(self.path, "private-id")
            self.assertNotIn("private", json.dumps(data))
            self.assertIsNone(data["status"])
            self.assertIsNone(data["http_status"])
            self.assertIsNone(data["received_at_ms"])
            self.assertIsNone(data["first_response_ms"])
            self.assertIsNone(data["calls"])
            db.execute("UPDATE cursor_run_traces SET received_at_ms = 1000")
            db.commit()
            self.assertIsNone(report(self.path, "private-id")["calls"][0]["http_status"])
