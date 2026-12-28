"""The log says what the app holds in memory, part by part, and where a script's time went (owner, 2026-12-28: "optimise
the memory and CPU usage"). Invented processes."""
from __future__ import annotations

import asyncio
import logging
import types

from vesta_agent import usage_log
from vesta_agent.script_run import ScriptAnswer
from vesta_shared.ha_client import McpSession
from vesta_shared.script import SAVED_FROM, say_reads
from vesta_shared.store import SAVED, Store


def _process(proc, pid: int, args: list[str], kb: int) -> None:
    d = proc / str(pid)
    d.mkdir(parents=True)
    (d / "cmdline").write_text("\0".join(args) + "\0")
    (d / "status").write_text(f"Name:\tx\nVmRSS:\t{kb + 9000} kB\nRssAnon:\t{kb} kB\nRssFile:\t9000 kB\n")


def test_the_memory_line_names_each_part_and_never_its_arguments(tmp_path):
    proc, cg = tmp_path / "proc", tmp_path / "cg"
    _process(proc, 10, ["/opt/x/bin/python3.13", "-P", "-m", "vesta_agent", "--token", "s3cret"], 61440)
    _process(proc, 11, ["/usr/bin/python3", "/opt/x/ha-mcp-web", "http://key:s3cret@host"], 92160)
    _process(proc, 12, ["s6-svscan", "/run/s3cret"], 200)
    _process(proc, 13, ["/bin/s3cret=1 odd"], 5120)
    _process(proc, 14, ["python3", "--token", "s3cret"], usage_log.SMALL_KB)
    _process(proc, 15, ["python3", "/x/just_under.py"], usage_log.SMALL_KB - 1)
    (proc / "self").mkdir()
    cg.mkdir()
    (cg / "memory.current").write_text(f"{300 * 1048576}\n")
    (cg / "memory.stat").write_text(f"anon {160 * 1048576}\nfile {130 * 1048576}\nkernel 5\n")
    (cg / "io.stat").write_text(f"8:0 rbytes=5 wbytes={40 * 1048576} rios=1\n8:16 rbytes=0 wbytes={2 * 1048576}\n")
    said = usage_log.line(usage_log.parts(str(proc)), usage_log.totals(str(cg)))
    assert said == ("Memory: 300 MB in all, 160 MB held, 130 MB of files, 42 MB written to disk; "
                    "by part, MB: ha-mcp-web 90, vesta_agent 60, others 8, python 3")


def test_a_counter_that_cannot_be_read_is_left_out(tmp_path):
    assert usage_log.line(usage_log.parts(str(tmp_path / "none")), usage_log.totals(str(tmp_path / "none"))) == ""


def test_the_running_agent_writes_the_line_soon_after_its_start(tmp_path, monkeypatch, caplog):
    monkeypatch.setattr(usage_log, "FIRST_S", 0.01)
    monkeypatch.setattr(usage_log, "parts", lambda: {"vesta_agent": 61440})

    async def go():
        stop = asyncio.Event()
        task = asyncio.create_task(usage_log.watch(stop))
        for _ in range(200):
            if "Memory:" in caplog.text:
                break
            await asyncio.sleep(0.01)
        stop.set()
        await asyncio.wait_for(task, 5)
    with caplog.at_level(logging.INFO, logger="vesta"):
        asyncio.run(go())
    assert "vesta_agent 60" in caplog.text


def test_each_read_of_the_villa_is_timed_a_failed_one_too(monkeypatch):
    s = McpSession("http://127.0.0.1:9/x")
    s.ready = True
    clock = iter([10.0, 12.5, 20.0, 21.0])
    # this module's clock alone: the machine's own is read by every thread still running beside the test
    monkeypatch.setattr("vesta_shared.ha_client.time", types.SimpleNamespace(monotonic=lambda: next(clock)))
    answers = iter([{"content": []}, RuntimeError("no answer")])

    def post(*_a, **_k):
        a = next(answers)
        if isinstance(a, Exception):
            raise a
        return a
    monkeypatch.setattr(s, "_post", post)
    s.call_raw("ha_get_logs", {})
    try:
        s.call_raw("ha_get_logs", {})
    except RuntimeError:
        pass
    assert s.calls == {"ha_get_logs": 2} and s.seconds == {"ha_get_logs": 3.5}


def test_a_scripts_line_says_how_long_each_read_took_and_what_was_saved_whole(tmp_path, capsys):
    SAVED.clear()
    st = Store(str(tmp_path / "s.sqlite"))
    for _ in range(2):                                      # the same again writes nothing: counted once
        st.cache_put("kept-history", "x" * 204800)
    st.cache_put("just-under", "x" * (SAVED_FROM - 3))       # as JSON, two quotes more
    st.cache_put("just-at", "x" * (SAVED_FROM - 2))
    say_reads({"ha_get_logs": 5, "ha_get_state": 14}, {"ha_get_logs": 1.84, "ha_get_state": 0.42})
    assert capsys.readouterr().err == "reads: 14 ha_get_state 0.4 s, 5 ha_get_logs 1.8 s; saved kept-history 200 kB, just-at 50 kB\n"
    SAVED.clear()


def test_a_stopped_script_says_why_not_what_it_had_read():
    ans = ScriptAnswer(1, "", "The settings file is missing.\nreads: 3 ha_get_state 0.2 s\n", 1.0)
    assert ans.error == "The settings file is missing."
    assert ScriptAnswer(1, "", "reads: 3 ha_get_state 0.2 s\n", 1.0).error == "exit 1"
