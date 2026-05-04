"""Desktop launcher: starts uvicorn in a thread, opens a pywebview window."""
from __future__ import annotations

import socket
import threading
import time

import uvicorn
import webview

from round_robin.server import app


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _wait_until_ready(host: str, port: int, timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with socket.create_connection((host, port), timeout=0.5):
                return
        except OSError:
            time.sleep(0.1)


def main() -> None:
    port = _free_port()
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    _wait_until_ready("127.0.0.1", port)
    webview.create_window("Round Robin", f"http://127.0.0.1:{port}", width=1280, height=820)
    webview.start()
    server.should_exit = True


if __name__ == "__main__":
    main()
