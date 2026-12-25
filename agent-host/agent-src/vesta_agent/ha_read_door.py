"""The scripts' door to Home Assistant: reads only, kept by the agent (security audit A3-1, 2026-12-25).

⚠️ "READ-ONLY" WAS THE SCRIPT'S MANNERS. A skill's script was handed the HA MCP server's own address and a variable
(VESTA_HA_READ_ONLY) its client library obeyed: a script that posted to the address itself could call any tool (a
lock, the alarm, a siren). The server's address is now a secret only the agent holds (vesta_host.contract), and a
script is given THIS address instead: a small local server inside the agent that passes on a request only when it is
one a read-only client may make (read_guard.read_only_refusal, the rule McpClient applies to itself), and answers
every other one itself, without asking the server.

One per agent process, started at the first script; its own path is random too. It runs in its own threads: a script
is waited for in a worker thread, and its reads must be answered meanwhile.
"""
from __future__ import annotations

import json
import logging
import secrets
import threading
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from vesta_shared.ha_client import read_timeout_s
from vesta_shared.read_guard import read_only_refusal

log = logging.getLogger("vesta")

HOST = "127.0.0.1"
#: What a client says besides calling a tool: opening its session and listing the tools. Nothing else is passed on.
PLAIN = {"initialize", "ping", "tools/list", "notifications/initialized", "notifications/cancelled"}
#: The request's headers handed to the server, and the answer's handed back
PASSED = ("content-type", "accept", "mcp-session-id", "mcp-protocol-version", "user-agent")
ANSWERED = ("content-type", "mcp-session-id")
#: JSON-RPC's "invalid request"
REFUSED = -32600
#: the largest request body read (a tool call's arguments are a few hundred characters)
MAX_BODY = 1_000_000

_lock = threading.Lock()
_doors: dict[str, "Door"] = {}


def refusal(message) -> str | None:
    """Why one JSON-RPC message is not passed on, or None."""
    if not isinstance(message, dict):
        return "not a request"
    method = message.get("method")
    if method in PLAIN:
        return None
    if method != "tools/call":
        return f"{method!r} is not open to a skill script"
    params = message.get("params") if isinstance(message.get("params"), dict) else {}
    name, args = params.get("name"), params.get("arguments")
    if not isinstance(name, str) or not isinstance(args, (dict, type(None))):
        return "not a tool call"
    return read_only_refusal(name, args, raw=True)


class Door:
    def __init__(self, upstream: str):
        self.upstream = upstream
        self.path = "/read-" + secrets.token_hex(16)
        door = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"
            timeout = 30                            # a script that stops sending never holds a thread forever

            def log_message(self, *_a):             # never the request line: it holds the path
                pass

            def _answer(self, status: int, body: bytes, headers: dict | None = None) -> None:
                self.send_response(status)
                for k, v in (headers or {"Content-Type": "application/json"}).items():
                    self.send_header(k, v)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                self._answer(405, b"{}")

            do_DELETE = do_PUT = do_GET

            def do_POST(self):
                try:
                    size = int(self.headers.get("Content-Length") or 0)
                except ValueError:
                    size = -1
                if self.path != door.path or not 0 <= size <= MAX_BODY:
                    self.close_connection = True
                    # a body just over the size is read and dropped first, so the script reads the answer and not a
                    # broken connection; a far larger one is not read at all
                    left = size if self.path == door.path and MAX_BODY < size <= 2 * MAX_BODY else 0
                    while left > 0:
                        got = self.rfile.read(min(left, 65536))
                        if not got:
                            break
                        left -= len(got)
                    return self._answer(404, b"{}")
                raw = self.rfile.read(size)
                try:
                    message = json.loads(raw)
                except ValueError:
                    return self._answer(400, b"{}")
                # one message a request (a list of them is refused whole: the server is asked nothing)
                why = refusal(message)
                if why:
                    call = (message.get("params") or {}).get("name") if isinstance(message, dict) and isinstance(
                        message.get("params"), dict) else None
                    log.warning("A skill script asked the villa's system for %s: refused (%s)",
                                call or (message.get("method") if isinstance(message, dict) else "a request"), why)
                    rid = message.get("id") if isinstance(message, dict) else None
                    return self._answer(200, json.dumps({"jsonrpc": "2.0", "id": rid,
                                                         "error": {"code": REFUSED, "message": why}}).encode())
                # ⚠️ WHAT WAS JUDGED IS WHAT IS SENT (review of 2026-12-25): the bytes received went on as they came, and
                # a body two readers read differently (a key written twice) would be judged as one request and run as
                # another. The message as read here, written again.
                req = urllib.request.Request(door.upstream, data=json.dumps(message).encode(), method="POST", headers={
                    k: v for k, v in self.headers.items() if k.lower() in PASSED})
                try:
                    with urllib.request.urlopen(req, timeout=read_timeout_s()) as r:
                        status, got, body = r.status, r.headers, r.read()
                except urllib.error.HTTPError as e:
                    status, got, body = e.code, e.headers or {}, e.read() or b""
                except Exception as e:  # noqa: BLE001 — never the address: it is the secret
                    return self._answer(502, json.dumps({"error": f"ha-mcp unreachable ({type(e).__name__})"}).encode())
                self._answer(status, body, {k: v for k, v in got.items() if k.lower() in ANSWERED})

        self.server = ThreadingHTTPServer((HOST, 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, name="ha-read-door", daemon=True).start()

    @property
    def url(self) -> str:
        return f"http://{HOST}:{self.server.server_address[1]}{self.path}"

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


def url_for(upstream: str) -> str:
    """The address a script is given in place of the HA MCP server's `upstream` ("" stays "")."""
    if not upstream:
        return ""
    with _lock:
        door = _doors.get(upstream)
        if door is None:
            door = _doors[upstream] = Door(upstream)
        return door.url
