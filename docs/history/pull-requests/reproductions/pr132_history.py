"""Model the matching decisions in haohaomin/cursor-byok #132 using invented records only."""
import sqlite3
from contextlib import closing

# Only the current user bubble has the lookup request ID. The owner tag is
# ground truth for diagnostics and is not considered by the selection rules.
OLD = ("assistant", "previous", "OK", "")
CURRENT = ("assistant", "current", "OK", "")
QUESTION = ("user", "current", "new question", "")
OTHER = ("assistant", "previous", "different", "")
FILL = ("user", "previous", "earlier question", "")
OK = [(210, "current", "OK", "")]


def select(db, starts, target, previous_head=False):
    request, = db.execute("SELECT ordinal FROM bubbles WHERE role='user' AND request_id='current' "
                          "AND created <= ? ORDER BY ordinal DESC LIMIT 1", (target,)).fetchone()
    next_turn = db.execute("SELECT created FROM bubbles WHERE ordinal > ? AND role='user' "
                           "ORDER BY ordinal LIMIT 1", (request,)).fetchone()
    end = min([s for s in starts if s > target] + ([next_turn[0]] if next_turn else [10**9]))
    if starts.count(target) > 1:
        end = target
    bucket = db.execute("SELECT owner, body, tool FROM bubbles WHERE ordinal > ? AND role='assistant' "
                        "AND created >= ? AND created < ? ORDER BY ordinal LIMIT 256",
                        (request, target, end)).fetchall()
    clues = {text.strip() for _, text, _ in bucket if text.strip()}
    tools = {tool for _, _, tool in bucket if tool}
    count, = db.execute("SELECT count(*) FROM messages").fetchone()
    if count and (previous_head or count <= 512):
        assistants = [(owner, text, tool) for role, owner, text, tool in
                      db.execute("SELECT role,owner,body,tool FROM messages ORDER BY ordinal LIMIT 512")
                      if role == "assistant"]
        if assistants and (clues or tools):
            matches = [owner for owner, text, tool in assistants
                       if clues <= {text.strip()} and tools <= {tool}]
            if len(matches) == 1:
                return "state", matches[0]
            if matches or count <= 512:
                return "ambiguous", ""
    return "bubble", ",".join(row[0] for row in bucket)


def run():
    cases = [
        ("unique", [OTHER, QUESTION, CURRENT], OK, [100, 200], ("state", "current")),
        ("same-ms", [QUESTION, CURRENT], OK, [200, 200], ("bubble", "")),
        ("split clues", [OLD, QUESTION, ("assistant", "current", "result", "read")],
         [(210, "current", "OK", "read")], [100, 200], ("ambiguous", "")),
        ("two replies", [OLD, QUESTION, CURRENT], OK, [100, 200], ("ambiguous", "")),
        ("late reply", [], [(210, "previous", "OK", "")], [100, 200], ("bubble", "previous")),
        ("pending write", [OLD, QUESTION], OK, [100, 200], ("state", "previous")),
        ("513 repeated", [OLD] + [FILL] * 510 + [QUESTION, CURRENT], OK,
         [100, 200], ("bubble", "current")),
        ("513 unique", [OTHER] + [FILL] * 510 + [QUESTION, CURRENT], OK,
         [100, 200], ("bubble", "current")),
        ("512 repeated", [OLD] + [FILL] * 509 + [QUESTION, CURRENT], OK,
         [100, 200], ("ambiguous", "")),
        ("513 late", [OTHER] + [FILL] * 510 + [QUESTION, CURRENT],
         [(210, "previous", "OK", "")], [100, 200], ("bubble", "previous")),
        ("no reply", [OLD, QUESTION], [], [100, 200], ("bubble", "")),
    ]
    with closing(sqlite3.connect(":memory:")) as db:
        db.executescript("""
            CREATE TABLE bubbles(ordinal INTEGER PRIMARY KEY, role TEXT, request_id TEXT,
                                 created INTEGER, owner TEXT, body TEXT, tool TEXT);
            CREATE TABLE messages(ordinal INTEGER PRIMARY KEY, role TEXT, owner TEXT, body TEXT, tool TEXT);
        """)
        for name, state, bubbles, starts, expected in cases:
            db.execute("DELETE FROM messages")
            db.execute("DELETE FROM bubbles")
            db.execute("INSERT INTO bubbles VALUES (0,'user','current',90,'current','new question','')")
            db.executemany("INSERT INTO bubbles VALUES (?,'assistant',NULL,?,?,?,?)",
                           [(index, *bubble) for index, bubble in enumerate(bubbles, 1)])
            db.executemany("INSERT INTO messages(role,owner,body,tool) VALUES (?,?,?,?)", state)
            old = select(db, starts, 200, previous_head=True)
            new = select(db, starts, 200)
            print(name, len(state), old, "->", new)
            assert new == expected
            if name == "513 repeated":
                assert old == ("state", "previous")
            else:
                assert old == new


if __name__ == "__main__":
    run()
