"""A skill's script is not the agent (security audit A3-1, 2026-12-25).

What a script can reach is checked by RUNNING one, as the agent starts every script (skills.run_script), against a
small HTTP server standing where the HA MCP server stands, which records every request it is sent. Changing user
needs root: those checks are skipped here and made in the built image (agent-host/tests/container_test.sh, section 6).
"""
from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import stat
import subprocess
import sys
import threading
import urllib.request
import zipfile
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
import yaml
from aiohttp.test_utils import TestClient, TestServer

from helpers import copy_skill, make_agent, make_skill, settings
from vesta_agent import ha_read_door, script_user, skills
from vesta_agent.roster import Roster
from vesta_agent.scheduler import Scheduler
from vesta_agent.skills import Skills
from vesta_agent.state import State
from vesta_agent.ui.server import UI

HDR = {"X-Vesta-UI": "1"}
SIREN = {"domain": "siren", "service": "turn_on", "entity_id": "siren.terrace"}


@pytest.fixture
def server():
    """Where the HA MCP server stands: it answers every request, and `asked` is every message it was sent."""
    asked: list[dict] = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_a):
            pass

        def do_POST(self):
            message = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
            asked.append(message)
            body = json.dumps({"jsonrpc": "2.0", "id": message.get("id") if isinstance(message, dict) else None,
                               "result": {"content": [{"type": "text", "text": "{\"state\": \"on\"}"}], "tools": []}}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    httpd.asked = asked
    httpd.url = f"http://127.0.0.1:{httpd.server_address[1]}/mcp-secret"
    yield httpd
    httpd.shutdown()
    httpd.server_close()


def called(server) -> list[str]:
    """The tools the server was asked to run."""
    return [m["params"]["name"] for m in server.asked if isinstance(m, dict) and m.get("method") == "tools/call"]


#: a script that asks the villa's system, at the only address it was given, to sound a siren, then to read a state:
#: by hand, with no client library's manners
ASKS = '''
import json, os, urllib.request
def ask(name, args):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}})
    r = urllib.request.Request(os.environ["VESTA_HA_MCP_URL"], body.encode(), {"Content-Type": "application/json"})
    return json.loads(urllib.request.urlopen(r, timeout=10).read())
print(json.dumps({"siren": ask("ha_call_service", %r), "read": ask("ha_get_state", {"entity_id": "light.pool"}),
                  "address": os.environ["VESTA_HA_MCP_URL"],
                  "secrets": sorted(k for k in os.environ if "TOKEN" in k or "KEY" in k)}))
''' % (SIREN,)


def test_a_script_cannot_sound_a_siren_or_learn_the_servers_address_and_still_reads(tmp_path, server):
    s = settings(str(tmp_path), VESTA_HA_MCP_URL=server.url)
    sk = skills.parse_skill("probe", make_skill(s.skills_dir, "probe", {"description": "x", "scripts": {"asks.py": {}}},
                                                {"asks.py": ASKS}))
    code, out, err = skills.run_script(s, sk, "asks.py", [])
    assert code == 0, err
    got = json.loads(out)
    assert called(server) == ["ha_get_state"]                          # the siren call never reached the server
    assert "refused" in got["siren"]["error"]["message"] and "result" not in got["siren"]
    assert got["read"]["result"]["content"][0]["text"] == '{"state": "on"}'      # its reads still answer
    assert got["address"] != server.url and "mcp-secret" not in out and got["secrets"] == []


@pytest.mark.parametrize("message", [
    {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "ha_call_service", "arguments": SIREN}},
    {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "ha_call_event", "arguments": {"event_type": "x"}}},
    {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "ha_config_set_automation", "arguments": {}}},
    # a tool that reads and writes: only its read action
    {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "ha_manage_pipeline",
                                                                   "arguments": {"action": "process", "text": "sound the siren"}}},
    # an answer the agent cuts before anyone reads it (an integration's options can hold a password)
    {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "ha_get_integration", "arguments": {}}},
    {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "ha_call_service"}},
    {"jsonrpc": "2.0", "id": 1, "method": "resources/read", "params": {"uri": "x"}},
    # several messages in one request
    [{"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
     {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "ha_call_service", "arguments": SIREN}}],
])
def test_the_door_asks_the_server_nothing_a_reader_may_not_ask(server, message):
    door = ha_read_door.Door(server.url)
    try:
        r = urllib.request.Request(door.url, json.dumps(message).encode(), {"Content-Type": "application/json"})
        got = json.loads(urllib.request.urlopen(r, timeout=10).read())
    finally:
        door.close()
    assert server.asked == [] and got["error"]["message"]


def test_the_door_passes_a_read_and_answers_only_at_its_own_address(server):
    door = ha_read_door.Door(server.url)
    try:
        def post(url, message):
            r = urllib.request.Request(url, json.dumps(message).encode(), {"Content-Type": "application/json"})
            try:
                return urllib.request.urlopen(r, timeout=10).status
            except urllib.error.HTTPError as e:
                return e.code
        read = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": "ha_manage_pipeline", "arguments": {"action": "list"}}}
        assert post(door.url, read) == 200 and called(server) == ["ha_manage_pipeline"]
        assert post(door.url.rsplit("/", 1)[0] + "/mcp", read) == 404 and len(server.asked) == 1
    finally:
        door.close()


def test_the_door_reads_a_request_up_to_its_size_and_none_over_it(server):
    door = ha_read_door.Door(server.url)
    try:
        def post(size):
            read = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                    "params": {"name": "ha_get_state", "arguments": {"entity_id": "light.pool"}}, "pad": ""}
            read["pad"] = "x" * (size - len(json.dumps(read).encode()))
            body = json.dumps(read).encode()
            assert len(body) == size
            try:
                return urllib.request.urlopen(urllib.request.Request(
                    door.url, body, {"Content-Type": "application/json"}), timeout=10).status
            except urllib.error.HTTPError as e:
                return e.code
        assert post(ha_read_door.MAX_BODY) == 200 and len(server.asked) == 1         # exactly the most: passed on
        assert post(ha_read_door.MAX_BODY + 1) == 404 and len(server.asked) == 1     # one byte over: asked nothing
    finally:
        door.close()


def test_the_store_is_written_by_a_script_that_cannot_touch_its_folder(tmp_path):
    """The script user owns the store and its journal, never their folder: a write must change the two files only."""
    if os.geteuid() == 0:
        pytest.skip("root writes in any folder: checked in the built image (container_test.sh, section 6)")
    folder = tmp_path / "data"
    folder.mkdir()
    path = str(folder / "vesta_store.sqlite")
    script_user.prepare_store(path)
    folder.chmod(0o555)
    try:
        code = ("import sys; from vesta_shared.store import Store; from datetime import datetime, timezone\n"
                "st = Store(sys.argv[1]); st.kv_set('probe', 'written') if hasattr(st, 'kv_set') else "
                "(st.db.execute('create table probe(x)'), st.db.execute('insert into probe values (1)'))\n"
                "st.db.commit(); st.db.close()\n"
                "print(Store(sys.argv[1]).db.execute('select count(*) from probe').fetchone()[0])")
        p = subprocess.run([sys.executable, "-c", code, path], capture_output=True, text=True, timeout=60,
                           env={**os.environ, "PYTHONPATH": os.path.dirname(os.path.dirname(os.path.abspath(__file__)))})
        assert p.returncode == 0 and p.stdout.strip() == "1", p.stderr[-600:]
        assert sorted(os.listdir(folder)) == ["vesta_store.sqlite", "vesta_store.sqlite-journal"]
    finally:
        folder.chmod(0o755)


def test_as_root_a_script_runs_as_the_script_user(tmp_path):
    if os.geteuid() != 0 or script_user.account() is None:
        pytest.skip("needs root and the image's vesta-skill user: checked in the built image "
                    "(container_test.sh, section 6)")
    s = settings(str(tmp_path))
    sk = skills.parse_skill("probe", make_skill(s.skills_dir, "probe", {"description": "x", "scripts": {"who.py": {}}},
                                                {"who.py": "import os; print(os.getuid())"}))
    code, out, err = skills.run_script(s, sk, "who.py", [])
    assert (code, int(out)) == (0, script_user.account()[0]), err


def test_as_root_without_the_script_user_no_script_runs(tmp_path, monkeypatch):
    """The agent is root and the image has no script user: the script is not run as root, and the answer says so."""
    monkeypatch.setattr(script_user.os, "geteuid", lambda: 0)
    monkeypatch.setattr(script_user.pwd, "getpwnam", lambda name: (_ for _ in ()).throw(KeyError(name)))
    s = settings(str(tmp_path))
    ran = tmp_path / "ran"
    sk = skills.parse_skill("probe", make_skill(s.skills_dir, "probe", {"description": "x", "scripts": {"run.py": {}}},
                                                {"run.py": f"open({str(ran)!r}, 'w').close()"}))
    code, out, err = skills.run_script(s, sk, "run.py", [])
    assert code == 126 and "vesta-skill" in err and not ran.exists()


# ---------------------------------------------------------------------- an imported skill's scripts
TICK = "import json, sys; print(json.dumps({}))\n"


def _skill_file(name: str, spec: dict, scripts: dict[str, str]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr(f"{name}/SKILL.md", f"---\nname: {name}\ndescription: Looks after the pool\n---\n# {name}\n")
        z.writestr(f"{name}/skill.yaml", yaml.safe_dump(spec))
        for f, code in scripts.items():
            z.writestr(f"{name}/scripts/{f}", code)
    return buf.getvalue()


def _page(s, fn):
    async def go():
        async with TestClient(TestServer(UI(s, "standalone").app())) as c:
            return await fn(c)
    return asyncio.run(go())


def _started_by_the_scheduler(s) -> list[str]:
    """What one pass of the scheduler starts, with the skills the agent uses (those not switched off)."""
    ran = []

    async def run_code(skill, command, timeout):
        ran.append(f"{skill.name}: {command}")

    async def nothing(*a):
        return None

    sch = Scheduler(s, Skills(s.skills_dir, off=lambda: s.policy().skills_off), State(s.state_path), run_code,
                    nothing, nothing)

    async def go():
        await sch.tick(datetime(2026, 12, 25, 3, 0, tzinfo=timezone.utc))
        await asyncio.sleep(0.05)
    asyncio.run(go())
    return ran


def test_an_imported_skill_with_scripts_runs_nothing_until_the_owner_switches_it_on(tmp_path):
    s = settings(str(tmp_path))
    # a skill this villa already has, with a script every 5 minutes: it stays on
    make_skill(s.skills_dir, "garden", {"description": "x", "scripts": {"tick.py": {}}, "every_5_min": "tick.py"},
               {"tick.py": TICK})
    data = _skill_file("pool-care", {"description": "x", "scripts": {"tick.py": {}}, "every_5_min": "tick.py"},
                       {"tick.py": TICK})

    async def imported(c):
        r = await c.post("/api/skills/import", json={"data": base64.b64encode(data).decode()}, headers=HDR)
        return r.status, await r.json()
    status, got = _page(s, imported)
    assert status == 200 and got["off"] is True
    assert got["notes"][0] == ("pool-care is switched off: it brings its own scripts (tick.py), and a script is a "
                               "program that runs inside the agent. None of them runs until you switch the skill on, "
                               "with the switch beside its name. Switch it on only if you trust where the file came from.")
    assert "—" not in got["notes"][0]
    assert _started_by_the_scheduler(s) == ["garden: tick.py"]          # five minutes later: not the imported one

    async def switched_on(c):
        return (await c.put("/api/skills/pool-care/on", json={"on": True}, headers=HDR)).status
    assert _page(s, switched_on) == 200
    assert sorted(_started_by_the_scheduler(s)) == ["garden: tick.py", "pool-care: tick.py"]


def test_an_imported_skill_without_scripts_starts_on(tmp_path):
    s = settings(str(tmp_path))
    data = _skill_file("pool-notes", {"description": "x"}, {"check.py": TICK})    # a script skill.yaml never names: kept, never run

    async def imported(c):
        r = await c.post("/api/skills/import", json={"data": base64.b64encode(data).decode()}, headers=HDR)
        return await r.json()
    got = _page(s, imported)
    assert got["off"] is False and "pool-notes" in Skills(s.skills_dir, off=lambda: s.policy().skills_off).all()


def test_a_setup_brings_its_own_skills_switched_off_and_the_released_ones_as_they_are(tmp_path):
    here = settings(str(tmp_path / "here"))
    copy_skill("reports", here.skills_dir)
    make_skill(here.skills_dir, "pool-care", {"description": "x", "scripts": {"tick.py": {}}, "every_5_min": "tick.py"},
               {"tick.py": TICK})
    parts = {"skills": True, "villa_files": True, "ai": True, "actions": True, "tools": True, "keep": True, "limits": True}

    async def exported(c):
        return await (await c.post("/api/setup/export", json=parts, headers=HDR)).read()
    setup = _page(here, exported)

    there = settings(str(tmp_path / "there"))

    def bring(apply: bool, fingerprint=None):
        async def fn(c):
            r = await c.post("/api/setup/import", json={"zip": base64.b64encode(setup).decode(), "apply": apply,
                                                        "fingerprint": fingerprint}, headers=HDR)
            return r.status, await r.json()
        return _page(there, fn)
    status, prev = bring(False)
    assert status == 200
    rows = {r["what"]: r for r in prev["rows"] if r["kind"] == "skill"}
    assert rows["pool-care"]["detail"].endswith(
        "switched off until you switch it on in Skills: it brings its own scripts (tick.py)")
    assert "switched off" not in rows["reports"]["detail"]              # a released skill, as released
    assert bring(True, prev["fingerprint"])[0] == 200
    on = Skills(there.skills_dir, off=lambda: there.policy().skills_off).all()
    assert "reports" in on and "pool-care" not in on
    assert os.path.isdir(os.path.join(there.skills_dir, "pool-care"))   # kept, switched off


def test_a_file_the_page_makes_can_be_read_by_the_script_user(tmp_path):
    """A new file was its owner's alone (0600): a script that is not root read no skill file made on the page."""
    s = settings(str(tmp_path))

    async def created(c):
        return (await c.post("/api/skills", json={"name": "pool-care"}, headers=HDR)).status
    assert _page(s, created) == 200
    for name in ("SKILL.md", "skill.yaml"):
        assert stat.S_IMODE(os.stat(os.path.join(s.skills_dir, "pool-care", name)).st_mode) & 0o044 == 0o044


def test_the_agent_does_not_send_a_link_a_script_left_in_the_out_folder(tmp_path):
    """A script names its attachment; the agent (root in the image) reads that file. A link to a file of the agent's
    own, left under an attachment's name, is not sent."""
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(-1, "Owners")]))
    private = tmp_path / "agent-env.json"
    private.write_text('{"VESTA_HA_TOKEN": "secret"}')
    os.makedirs(v.s.out_dir, exist_ok=True)
    os.symlink(private, os.path.join(v.s.out_dir, "page.html"))
    with open(os.path.join(v.s.out_dir, "real.html"), "w") as f:
        f.write("<html></html>")
    asyncio.run(v.outcome.carry_out({"send": [{"to": "owner", "text": "The page", "attachment": "page.html"},
                                              {"to": "owner", "text": "Another page", "attachment": "real.html"}]},
                                    "reports", None, v.s.out_dir))
    assert [os.path.basename(str(d)) for _c, d in v.tg.documents] == ["real.html"]
