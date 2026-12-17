"""Run the #346 catalog through the installed Cursor 3.34.8 selection code."""
from contextlib import closing
from http.client import HTTPConnection
from pathlib import Path
import os
import socket
import sqlite3
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
SERVER = HERE.parents[3] / "target/debug/cursor-server"
WORKBENCH = "/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench"


def populate(db):
    with closing(sqlite3.connect(db.as_uri() + "?mode=rw", uri=True)) as conn, conn:
        for kind in ("openai", "anthropic"):
            efforts = ["low", "medium", "high", "xhigh", "max"]
            if kind == "openai":
                efforts.extend(["none", None])
            for effort in efforts:
                name = f"{kind}-{effort or 'unset'}"
                conn.execute(
                    """INSERT INTO model_configs (
                        model_hash, display_name, model_id, model_type, base_url, api_key,
                        tooltip_data, reasoning_effort, anthropic_thinking_effort,
                        context_window_tokens, created_at_ms, updated_at_ms
                    ) VALUES (?, ?, ?, ?, 'http://127.0.0.1:1', 'test-only', 'demo', ?, ?, 272000, 1, 1)""",
                    (name, name, name, kind, effort if kind == "openai" else None,
                     effort if kind == "anthropic" else None),
                )


def run(root):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        address = sock.getsockname()
    db = root / "catalog.db"
    env = dict(PATH=os.environ["PATH"], HOME=str(root), TMPDIR=str(root),
               CURSOR_LISTEN_ADDR=f"{address[0]}:{address[1]}",
               CURSOR_DATABASE_URL="sqlite://" + str(db),
               HTTP_PROXY="http://127.0.0.1:1", HTTPS_PROXY="http://127.0.0.1:1",
               NO_PROXY="127.0.0.1")
    with subprocess.Popen([SERVER], cwd=root, env=env, stdout=subprocess.DEVNULL) as server:
        try:
            for _ in range(150):
                if server.poll() is not None:
                    raise RuntimeError("local server exited before serving the catalog")
                try:
                    with socket.create_connection(address, timeout=0.5):
                        break
                except OSError:
                    time.sleep(0.1)
            else:
                raise TimeoutError("local server did not start")
            populate(db)
            def fetch(path):
                with closing(HTTPConnection(*address, timeout=8)) as client:
                    # The local proxy rejects this HTTP upstream before any network request.
                    client.request("POST", path, b"", {
                        "content-type": "application/proto",
                        "x-server-upstream-url": "http://127.0.0.1:1",
                    })
                    response = client.getresponse()
                    body = response.read()
                    assert response.status == 200 and b"openai-low" in body and b"test-only" not in body
                    return body

            catalog = fetch("/aiserver.v1.AiService/AvailableModels")
            usable = fetch("/agent.v1.AgentService/GetUsableModels")
            assert usable == fetch("/aiserver.v1.AiService/GetUsableModels")
        finally:
            if server.poll() is None:
                server.terminate()
            server.wait(timeout=10)
    with socket.socket() as sock:
        assert sock.connect_ex(address) != 0
    payload = root / "catalog.pb"
    payload.write_bytes(catalog)
    details = root / "usable.pb"
    details.write_bytes(usable)
    for workbench in ("glass", "desktop"):
        subprocess.run(["node", HERE / "issue337_effort.mjs", WORKBENCH, payload, workbench, details],
                       check=True, cwd=root, env=env, timeout=30)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="issue346-") as directory:
        run(Path(directory).resolve())
