"""The host's log keeps what a person needs and drops the routine (owner, 2026-12-16).

The HA MCP sidecar logged every successful request (its calls to Home Assistant, its web server's access line for each
call of the Agent): over 10,000 lines an hour, a warning of the Agent's own drowned in them. Lines as the sidecar
writes them (ha-mcp 8.5, uvicorn's access format with ha-mcp's timestamp)."""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "rootfs" / "opt" / "vesta" / "host"))

from vesta_host.supervise import routine  # noqa: E402

DROPPED = [
    '2026-12-16 18:03:55 httpx INFO: HTTP Request: POST http://homeassistant:8123/api/services/script/vesta_visit_tell '
    '"HTTP/1.1 200 OK"',
    '2026-12-16 18:03:56 httpx INFO: HTTP Request: GET http://homeassistant:8123/api/states "HTTP/2 204 No Content"',
    '2026-12-16 18:03:55 INFO:     127.0.0.1:41234 - "POST /mcp HTTP/1.1" 200 OK',
]
KEPT = [
    '2026-12-16 18:03:57 httpx INFO: HTTP Request: GET http://homeassistant:8123/api/states/sensor.x '
    '"HTTP/1.1 404 Not Found"',
    '2026-12-16 18:03:57 INFO:     127.0.0.1:41234 - "POST /mcp HTTP/1.1" 500 Internal Server Error',
    '2026-12-16 18:03:58 ha_mcp.client WARNING: Home Assistant answered slowly (12 s)',
    '2026-12-16 18:03:59 INFO:     Started server process [42]',
    'Traceback (most recent call last):',
]


def test_a_request_that_succeeded_is_dropped():
    assert [ln for ln in DROPPED if not routine(ln)] == []


def test_a_failed_request_a_warning_and_anything_else_are_kept():
    assert [ln for ln in KEPT if routine(ln)] == []


def _kept(lines):
    from vesta_host.supervise import LogFilter
    f = LogFilter()
    return [ln for ln in lines if f.keep(ln)]


# its framework's copy of a message to the Agent, as rich lays it out (the villa's log, 2026-12-17 00:13:31)
TO_CLIENT = [
    "                    DEBUG    Sending INFO to client:             context.py:1349",
    "                             ha_get_history starting:",
    "                             source=history entities=1",
    "                             window=2026-12-12T20:56:11.678269+0",
    "                             0:00..2026-12-13T08:56:11.678269+00",
    "                             :00",
]


def test_a_message_copied_to_the_agent_is_dropped_whole():
    assert _kept(TO_CLIENT + TO_CLIENT) == []


def test_a_tool_error_and_the_lines_after_a_block_are_kept():
    error = ["[12/17/26 00:14:02] ERROR    Error calling tool 'ha_get_history'   server.py:1541",
             "                             Traceback (most recent call last):",
             '                               File "x.py", line 3, in run']
    after = ['2026-12-17 00:13:31 INFO:     127.0.0.1:46864 - "POST /mcp HTTP/1.1" 500 Internal Server Error',
             "2026-12-17 00:14:30 ha_mcp.tools.tools_entities INFO: Getting entity registry entries for 3 entities"]
    assert _kept(TO_CLIENT + error + after) == error + after
