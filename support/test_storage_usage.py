import contextlib
import io
import sqlite3
import tempfile
import unittest
from pathlib import Path

from storage_usage import report


class StorageUsageTests(unittest.TestCase):
    def test_trace_bytes_exclude_conversation_data_and_both_ends_of_edges(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.sqlite"
            with contextlib.closing(sqlite3.connect(path)) as db:
                db.executescript("""
                    CREATE TABLE blobs (blob_id BLOB PRIMARY KEY, data BLOB NOT NULL);
                    CREATE TABLE blob_edges (parent_blob_id BLOB, child_blob_id BLOB);
                    CREATE TABLE trace_only_blobs (blob_id BLOB PRIMARY KEY) WITHOUT ROWID;
                    INSERT INTO blobs VALUES
                        (X'01', zeroblob(4096)), (X'02', X'00FF'),
                        (X'03', zeroblob(1000)), (X'04', zeroblob(2000)),
                        (X'05', zeroblob(8000));
                    INSERT INTO trace_only_blobs SELECT blob_id FROM blobs WHERE blob_id <> X'05';
                    INSERT INTO blob_edges VALUES (X'03', X'04');
                """)
                for expected in ("4,098", "0"):
                    before = path.read_bytes()
                    output = io.StringIO()
                    with contextlib.redirect_stdout(output):
                        report(path)
                    rows = [line.split() for line in output.getvalue().splitlines()]
                    self.assertIn([expected, "trace_only_blob_data"], rows)
                    self.assertEqual(path.read_bytes(), before)
                    db.execute("DELETE FROM trace_only_blobs")
                    db.commit()

    def test_each_table_name_has_one_unambiguous_report_row(self):
        names = ["Ordinary", "Quarterly Notes", "月度笔记", "Quarter\nNotes", "Quarter\rNotes", r"Quarter\nNotes"]
        display = ["Ordinary", "Quarterly Notes", "月度笔记", r"Quarter\nNotes", r"Quarter\rNotes", r"Quarter\\nNotes"]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.sqlite"
            with contextlib.closing(sqlite3.connect(path)) as db:
                for index, name in enumerate(names):
                    quoted = '"' + name.replace('"', '""') + '"'
                    db.execute(f"CREATE TABLE {quoted} (value TEXT)")
                    db.execute(f"CREATE INDEX idx_{index} ON {quoted} (value)")
                    db.execute(f"INSERT INTO {quoted} VALUES (?)", ("ordinary sample",))
                db.commit()
                expected = dict(db.execute("SELECT coalesce(s.tbl_name,d.name),sum(d.pgsize) FROM dbstat AS d LEFT JOIN sqlite_schema AS s ON s.name=d.name AND s.type IN ('table','index') WHERE d.aggregate=1 GROUP BY 1"))
            stream = io.StringIO()
            with contextlib.redirect_stdout(stream):
                report(path)
            rows = stream.getvalue().split("Largest tables including indexes\n", 1)[1].splitlines()
            self.assertEqual(len(rows), len(expected))
            actual = {}
            for row in rows:
                size, label = row.strip().split("  ", 1)
                self.assertNotIn(label, actual)
                actual[label] = int(size.replace(",", ""))
            expected_display = {label: expected[name] for name, label in zip(names, display)}
            expected_display["sqlite_schema"] = expected["sqlite_schema"]
            self.assertEqual(actual, expected_display)


if __name__ == "__main__":
    unittest.main()
