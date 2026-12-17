"""Keep a partial Connect upload open while the disposable process shuts down."""
from contextlib import closing
from http.client import HTTPConnection, RemoteDisconnected
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time

from cursor_loopback import LOCAL, SERVER


def exercise():
    with tempfile.TemporaryDirectory() as directory, socket.socket() as sock:
        root = Path(directory)
        sock.bind((LOCAL, 0))
        port = sock.getsockname()[1]
        sock.close()
        env = dict(HOME=directory, PATH=os.environ["PATH"], CURSOR_LISTEN_ADDR=f"{LOCAL}:{port}",
                   CURSOR_DATABASE_URL="sqlite://" + str(root / "test.db"),
                   HTTP_PROXY="http://127.0.0.1:1", HTTPS_PROXY="http://127.0.0.1:1", NO_PROXY=LOCAL)
        with subprocess.Popen([SERVER], cwd=root, env=env, stdout=subprocess.DEVNULL) as server:
            try:
                for _ in range(150):
                    assert server.poll() is None
                    try:
                        with socket.create_connection((LOCAL, port), timeout=0.3):
                            break
                    except OSError:
                        time.sleep(0.1)
                with closing(HTTPConnection(LOCAL, port, timeout=15)) as client:
                    client.putrequest("POST", "/agent.v1.AgentService/Run")
                    client.putheader("Content-Type", "application/connect+proto")
                    client.putheader("Transfer-Encoding", "chunked")
                    client.putheader("X-Server-Upstream-Url", "http://127.0.0.1:1")
                    client.endheaders()
                    client.send(b"2\r\n\0\0\r\n")
                    time.sleep(0.2)
                    start = time.monotonic()
                    server.terminate()
                    try:
                        response = client.getresponse()
                        payload = response.read()
                    except RemoteDisconnected:
                        payload = b""
                    assert server.wait(timeout=13) == 0
                    elapsed = time.monotonic() - start
                    print("stop seconds", round(elapsed, 3), "response", payload[:128], flush=True)
                    assert elapsed < 3 and payload[:1] == b"\x02"
                    assert int.from_bytes(payload[1:5], "big") == len(payload) - 5
                    assert json.loads(payload[5:])["error"]["code"] == "canceled"
            finally:
                if server.poll() is None:
                    server.terminate()


if __name__ == "__main__":
    exercise()
