"""Report SQLite page usage and trace payload sizes without exporting any content."""

import argparse
import sqlite3
from contextlib import closing
from pathlib import Path


def report(path):
    path = path.expanduser().resolve(strict=True)
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("BEGIN")
        total, free = db.execute(
            """SELECT page_count * page_size, freelist_count * page_size
               FROM pragma_page_count, pragma_page_size, pragma_freelist_count"""
        ).fetchone()
        tables = db.execute(
            """SELECT coalesce(s.tbl_name, d.name), sum(d.pgsize)
               FROM dbstat AS d LEFT JOIN sqlite_schema AS s
                 ON s.name = d.name AND s.type IN ('table', 'index')
               WHERE d.aggregate = 1
               GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 10"""
        ).fetchall()
        # Match Store::clear_trace_artifacts_tx. Count each stored payload once,
        # even if several traces use it. Keep this in the page report's snapshot.
        trace_bytes = None
        if db.execute(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'trace_only_blobs'"
        ).fetchone():
            # Visit only marked IDs, even on databases without query statistics.
            (trace_bytes,) = db.execute(
                """SELECT coalesce(sum(length(b.data)), 0)
                   FROM trace_only_blobs AS t CROSS JOIN blobs AS b USING (blob_id)
                   WHERE NOT EXISTS (
                       SELECT 1 FROM blob_edges AS e
                       WHERE e.parent_blob_id = t.blob_id OR e.child_blob_id = t.blob_id
                   )"""
            ).fetchone()

    # The WAL can contain multiple versions of the same pages. Show it separately.
    try:
        wal = path.with_name(path.name + "-wal").stat().st_size
    except FileNotFoundError:
        wal = 0
    print(f"{'Bytes':>15}  Item")
    for name, size in [("database", total), ("free_pages", free), ("wal_file", wal)]:
        print(f"{size:15,d}  {name}")
    if trace_bytes is not None:
        print(f"{trace_bytes:15,d}  trace_only_blob_data")
    print("\nLargest tables including indexes")
    for name, size in tables:
        # Keep each table and its size on one line, even for quoted identifiers.
        shown = name.replace("\\", "\\\\").replace("\r", "\\r").replace("\n", "\\n")
        print(f"{size:15,d}  {shown}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    args = parser.parse_args()
    try:
        report(args.database)
    except (OSError, sqlite3.Error) as exc:
        parser.exit(1, f"{exc}\n")
