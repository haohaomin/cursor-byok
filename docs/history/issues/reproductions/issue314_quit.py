"""macOS. Only run a dedicated unsigned test bundle with a clean data directory."""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import socket
import subprocess
import sys
import tempfile
import time

BASE = Path(__file__).resolve().parents[4]
BEFORE = sys.argv[1:2] == ["--before"]
TITLE = "Cursor BYOK Quit Test" if BEFORE else "Cursor BYOK Exit Probe"
CONTENTS = BASE / "target/release/bundle/macos" / (TITLE + ".app") / "Contents"
BINARY = CONTENTS / "MacOS/cursor-byok-desktop"


def run(ax, mode):
    with tempfile.TemporaryDirectory(prefix="issue314-") as name:
        home = Path(name).resolve()
        local = "127.0.0.1"
        env = dict(PATH=os.environ["PATH"], HOME=str(home), TMPDIR=str(home), NO_PROXY=local,
                   HTTP_PROXY="http://127.0.0.1:1", HTTPS_PROXY="http://127.0.0.1:1",
                   RUST_LOG="cursor_byok_desktop=info,cursor_server=info")
        start = time.time()
        with (home / "output").open("wb") as out:
            proc = subprocess.Popen([BINARY], env=env, cwd=home, stdout=out, stderr=out)
        sock = None

        def press(title):
            assert proc.poll() is None
            return float(subprocess.check_output([ax, str(proc.pid), title], timeout=12))

        try:
            command = subprocess.check_output(["ps", "eww", "-p", str(proc.pid), "-o", "command="], text=True)
            assert str(BINARY) in command and f"HOME={home} " in command
            busy = mode in ("release", "timeout")
            if busy:
                deadline = time.monotonic() + 10
                while time.monotonic() < deadline and proc.poll() is None:
                    files = subprocess.run(["lsof", "-nP", "-p", str(proc.pid), "-Fn"], capture_output=True,
                                           text=True, check=True).stdout.splitlines()
                    opened = [Path(f[1:]).resolve() for f in files if ".cursor-byok-v3/" in f]
                    ports = [int(m[1]) for f in files if (m := re.fullmatch(r"n127\.0\.0\.1:(\d+)", f))]
                    if opened and len(ports) == 1:
                        break
                    time.sleep(0.05)
                else:
                    raise RuntimeError("test server unavailable")
                assert all(path.is_relative_to(home) for path in opened)
                sock = socket.create_connection((local, ports[0]), timeout=3)
                sock.sendall((f"POST /__byok-api__/api/models HTTP/1.1\r\nHost: {local}:{ports[0]}\r\n"
                              "Content-Type: application/json\r\nContent-Length: 1000\r\n"
                              "Expect: 100-continue\r\n\r\n").encode())
                assert sock.recv(4096).startswith(b"HTTP/1.1 100 Continue")
                sock.sendall(b"{")
            click = press(f"Quit {TITLE}" if mode == "application" else "退出")
            result = dict(case=mode, launch_ms=round(1000 * (click - start)))
            if busy:
                time.sleep(0.2)
                second = press("退出")
                result["second_ms"] = round(1000 * (second - click))
                if BEFORE:
                    result["exit_code"] = proc.wait(timeout=2)
                    result["exit_ms"] = round(1000 * (time.time() - click))
                    result["premature_eof"] = sock.recv(4096) == b""
                    print(json.dumps(result), flush=True)
                    assert result["exit_code"] == 0 and result["premature_eof"]
                    return
                time.sleep(0.4)
                assert proc.poll() is None, "second Quit bypassed shutdown"
                if mode == "release":
                    sock.close()
                    result["release_ms"] = round(1000 * (time.time() - click))
            result["exit_code"] = proc.wait(timeout=14)
            result["exit_ms"] = round(1000 * (time.time() - click))
            assert (home / ".cursor-byok-v3").is_dir()
            log = (home / "output").read_text(errors="replace")
            result["server_timeout"] = "graceful shutdown timed out" in log
            result["desktop_timeout"] = "desktop server shutdown timed out" in log
            print(json.dumps(result), flush=True)
            assert result["exit_code"] == 0 and not result["desktop_timeout"]
            assert result["server_timeout"] == (mode == "timeout")
            if mode == "timeout":
                assert sock.recv(4096) == b"" and result["exit_ms"] >= 9900
        finally:
            if sock:
                sock.close()
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=4)


if __name__ == "__main__":
    with (CONTENTS / "Info.plist").open("rb") as source:
        suffix = "current" if BEFORE else "dec15"
        assert plistlib.load(source)["CFBundleIdentifier"] == "dev.cursorbyok.issue314" + suffix
    if BEFORE:
        assert hashlib.sha256(BINARY.read_bytes()).hexdigest() == (
            "f65a94c33f43d7d8939d80347b218400223a16e7371a4298459b00fb77d0ee6e"
        )
    with tempfile.TemporaryDirectory() as temp:
        helper = Path(temp) / "menu"
        subprocess.run(["swiftc", Path(__file__).with_suffix(".swift"), "-o", helper], check=True)
        cases = ["release"] * 3 if BEFORE else (sys.argv[1:] or ["tray", "application", "release", "timeout"])
        for case in cases:
            assert case in {"tray", "application", "release", "timeout"}
            run(helper, case)
