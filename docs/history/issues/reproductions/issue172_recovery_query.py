"""Measure #172 recovery queries on an isolated SQLite database, without Cursor."""
from pathlib import Path
import sqlite3
import time

SERVER = Path(__file__).resolve().parents[4] / "server"
db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys = ON")
for migration in sorted((SERVER / "migrations").glob("*.sql")):
    db.executescript(migration.read_text())


def add_history(name, start, count):
    db.execute("INSERT INTO conversations(conversation_id, updated_at_ms) VALUES (?, 0)", (name,))
    db.executemany(
        """INSERT INTO conversation_checkpoints
           (checkpoint_id, conversation_id, parent_checkpoint_id, state_digest, created_at_ms)
           VALUES (?, ?, ?, ?, 0)""",
        ((i, name, i - 1 if i > start else None, i.to_bytes(32, "big"))
         for i in range(start, start + count + 1)),
    )
    db.execute(
        """INSERT INTO runs(run_id, conversation_id, base_checkpoint_id, head_checkpoint_id,
           run_kind, status, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, 'root', 'running', 0, 0)""",
        (name, name, start, start + count),
    )
    db.executemany(
        """INSERT INTO tool_rounds(round_id, run_id, base_checkpoint_id, assistant_json, status,
           created_at_ms, updated_at_ms) VALUES (?, ?, ?, '{}', 'settled', 0, 0)""",
        ((str(i), name, i) for i in range(start, start + count)),
    )
    db.executemany(
        """INSERT INTO tool_round_calls(round_id, call_index, call_id, model_call_id, name,
           arguments_json, status, completion_seq, committed_checkpoint_id, result_content,
           result_is_error) VALUES (?, 0, 'call', 'model', 'Read', '{}', 'completed', 0, ?, 'ok', 0)""",
        ((str(i), i + 1) for i in range(start, start + count)),
    )
    db.execute(
        """INSERT INTO cursor_tool_completions
           (round_id, call_id, request_id, tool_call, user_message, leading_steps)
           SELECT round_id, call_id, round_id, zeroblob(32), zeroblob(16), x''
           FROM tool_round_calls JOIN tool_rounds USING (round_id) WHERE run_id = ?""",
        (name,),
    )


def measure(file, short, full):
    source = (SERVER / "src" / "store" / file).read_text()
    start = source.index('"WITH RECURSIVE lineage(') + 1
    query = source[start:source.index('"', start)]
    baseline = query.replace("l CROSS JOIN tool_round_calls", "l JOIN tool_round_calls")
    assert baseline != query
    db.execute("UPDATE conversations SET current_checkpoint_id = 2 WHERE conversation_id = 'selected'")
    for statement in (baseline, query):
        plan = [row[-1] for row in db.execute("EXPLAIN QUERY PLAN " + statement, short)]
        before = time.perf_counter()
        for _ in range(10):
            rows = db.execute(statement, short).fetchall()
            assert len(rows) == 1 and rows[0][0] == "1"
        mean_ms = (time.perf_counter() - before) * 1000 / 10
        print(file, round(mean_ms, 3), "ms", [s for s in plan if " t " in s + " "])
        if statement == query:
            assert any("SEARCH t USING INDEX tool_round_calls_checkpoint" in s for s in plan)
    db.execute("UPDATE conversations SET current_checkpoint_id = 1001 WHERE conversation_id = 'selected'")
    rows = db.execute(query, full).fetchall()
    assert rows == db.execute(baseline, full).fetchall()
    assert [row[0] for row in rows] == [str(i) for i in range(1, 1001)]


add_history("selected", 1, 1000)
add_history("unrelated", 1002, 100000)
assert not db.execute("PRAGMA foreign_key_check").fetchall()
print("SQLite", sqlite3.sqlite_version)
for analyze in (False, True):
    if analyze:
        db.execute("ANALYZE")
    print("analyzed", analyze)
    measure("cursor_tool_completions.rs", (2,), (1001,))
    params = ("selected", 0, "cancelled")
    measure("tool_rounds.rs", params, params)
db.close()
