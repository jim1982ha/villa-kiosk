"""The start-up of the app (vesta-entrypoint), run for real against a folder standing for the container's root.

Security audit A3-1 (2026-12-25): the HA MCP sidecar answers at a secret address made at each start, which the agent
and the sidecar are told and no log shows; the folder that holds every token is root's alone.
"""
from __future__ import annotations

import json
import os
import stat
import subprocess
import sys
from pathlib import Path

HOST = Path(__file__).resolve().parents[1] / "rootfs"
TOKEN = "ha-TOKEN-0123456789"


def start(root: Path) -> tuple[dict, dict, str]:
    """One start: (the agent's environment, the sidecar's settings, everything the start printed)."""
    (root / "data").mkdir(parents=True, exist_ok=True)
    (root / "run/s6/container_environment").mkdir(parents=True, exist_ok=True)
    (root / "run/s6/container_environment/SUPERVISOR_TOKEN").write_text("supervisor-token")
    (root / "data/options.json").write_text(json.dumps({
        "ha_url": "http://homeassistant:8123", "kiosk_url": "http://kiosk:8099", "telegram_takeover": False,
        "log_level": "debug", "ha_token": TOKEN}))
    os.chmod(root / "data/options.json", 0o644)
    p = subprocess.run([sys.executable, str(HOST / "usr/bin/vesta-entrypoint")], capture_output=True, text=True,
                       timeout=60, env={"PATH": os.environ["PATH"], "VESTA_ROOT": str(root), "TZ": "UTC"})
    assert p.returncode == 0, p.stdout + p.stderr
    return (json.loads((root / "run/vesta/agent-env.json").read_text()),
            json.loads((root / "run/vesta/sidecar.json").read_text()), p.stdout + p.stderr)


def test_the_sidecar_answers_at_a_secret_address_new_at_each_start(tmp_path):
    env, sidecar, said = start(tmp_path)
    path = sidecar["env"]["MCP_SECRET_PATH"]
    secret = path.rsplit("-", 1)[1]
    assert path != "/mcp" and len(secret) == 64 and int(secret, 16) >= 0
    assert env["VESTA_HA_MCP_URL"] == f"http://127.0.0.1:9583{path}"        # the agent is told the same address
    assert secret not in said and TOKEN not in said
    # the list every log line is cleaned with holds it: the sidecar's own lines name the path
    assert secret in json.loads((tmp_path / "run/vesta/redact.json").read_text())
    again, _sidecar, _said = start(tmp_path)
    assert again["VESTA_HA_MCP_URL"] != env["VESTA_HA_MCP_URL"]


def test_what_holds_the_tokens_is_roots_alone(tmp_path):
    start(tmp_path)
    for private in ("run/vesta", "run/s6/container_environment"):
        assert stat.S_IMODE(os.stat(tmp_path / private).st_mode) == 0o700, private
    for private in ("run/vesta/agent-env.json", "run/vesta/sidecar.json", "run/vesta/redact.json", "data/options.json"):
        assert stat.S_IMODE(os.stat(tmp_path / private).st_mode) == 0o600, private
