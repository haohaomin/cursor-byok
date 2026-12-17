"""Check the #45 path migration and deletion plans without a live repository."""
from pathlib import Path
import re
import sqlite3

SERVER = Path(__file__).resolve().parents[4] / "server"
db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys = ON")
for migration in sorted((SERVER / "migrations").glob("*.sql")):
    if migration.name.startswith("0023_"):
        break
    db.executescript(migration.read_text())

# Include SQL wildcard characters and similar names on both sides of the range.
paths = [f"src%_{i % 1000}/demo{i}.rs" for i in range(19_997)]
paths.extend(["src%_77", "src%_77.", "src%_770"])
for repo in ("selected", "other"):
    db.execute("INSERT INTO repository_indexes(id, sync_id) VALUES (?, ?)", (repo, repo))
    db.executemany(
        """INSERT INTO repository_files(repository_id, wire_path, source_path, content, hash)
           VALUES (?, ?, ?, 'test', 'digest')""",
        ((repo, ".\\" + p.replace("/", "\\") if i % 2 else "./" + p, p)
         for i, p in enumerate(paths)),
    )

db.executescript((SERVER / "migrations/0023_repository_wire_key.sql").read_text())
assert db.execute("SELECT count(*) FROM repository_files WHERE wire_key != source_path").fetchone() == (0,)
source = (SERVER / "src/store/repositories.rs").read_text()
statements = re.findall(r'"(DELETE FROM repository_files WHERE repository_id = \?1? AND wire_key [^"]+)"', source)
exact, descendants = dict.fromkeys(statements)
target = "src%_77"
expected = {p for p in paths if p != target and not p.startswith(target + "/")}
print("SQLite", sqlite3.sqlite_version)
for analyze in (False, True):
    if analyze:
        db.execute("ANALYZE")
    db.execute("SAVEPOINT deletion")
    for query, count in [(exact, 1), (descendants, 20)]:
        args = ("selected", target)
        plan = db.execute("EXPLAIN QUERY PLAN " + query, args).fetchall()
        print("analyzed", analyze, plan)
        assert any("USING INDEX repository_files_by_wire_key" in row[-1]
                   and "wire_key" in row[-1].split("(")[-1] for row in plan)
        assert db.execute(query, args).rowcount == count
    for repo, entries in [("selected", expected), ("other", set(paths))]:
        rows = db.execute("SELECT source_path FROM repository_files WHERE repository_id = ?", (repo,))
        assert {row[0] for row in rows} == entries
    assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
    assert not db.execute("PRAGMA foreign_key_check").fetchall()
    db.execute("ROLLBACK TO deletion")
    db.execute("RELEASE deletion")
db.close()
