#!/usr/bin/env bash
# Runs the built image the way the Supervisor does and checks what a person
# would see in the app's log. Used locally and by CI after each image push.
#
# ⚠️ THE IMAGE, NOT THE SOURCE. The agent's tests prove the programs; this proves
# the s6 wiring around them — that init-vesta runs before the slot, that a
# failed validation really stops the container, and that nothing in the whole
# log (s6's own lines included) carries a secret.
#
# Usage: agent-host/tests/container_test.sh <image> [--platform linux/arm64]
set -euo pipefail

IMAGE="$1"; shift
PLATFORM=("$@")
WORK=$(mktemp -d)
FAILED=0
KEY="sk-ant-CONTAINERTEST-0123456789"
HATOKEN="eyJhbGciOiJIUzI1NiJ9.CONTAINERTEST"
TGTOKEN="123456:TELEGRAM-CONTAINERTEST"

cleanup() {
  docker rm -f vesta-ct >/dev/null 2>&1 || true
  # Files in the mounts were written by root inside the container.
  docker run --rm "${PLATFORM[@]}" --entrypoint /bin/rm -v "$WORK:/w" "$IMAGE" -rf /w/data /w/config /w/agent >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

# ⚠️ NEVER `docker logs | grep -q` UNDER pipefail: grep -q exits at its first
# match, docker logs dies of SIGPIPE, and the pipeline reports failure for a
# line that IS there — the longer the log, the likelier. Read it, then search.
has()  { local logs; logs=$(docker logs vesta-ct 2>&1); grep -qE -- "$1" <<<"$logs"; }
hasf() { local logs; logs=$(docker logs vesta-ct 2>&1); grep -qF -- "$1" <<<"$logs"; }
ok()   { echo "  PASS  $*"; }
bad()  {
  echo "  FAIL  $*"; FAILED=1
  # The job log needs a signed-in GitHub account; an annotation does not.
  [ -n "${GITHUB_ACTIONS:-}" ] && echo "::error title=container_test ${PLATFORM[*]:-}::$*"
  return 0
}
wait_log() {  # wait_log <text> <seconds>
  for _ in $(seq 1 $(( $2 * 2 ))); do
    hasf "$1" && return 0
    sleep 0.5
  done
  return 1
}
no_secret() {
  local logs; logs=$(docker logs vesta-ct 2>&1)
  for s in "$KEY" "$HATOKEN" "$TGTOKEN"; do
    if grep -qF "$s" <<<"$logs"; then bad "a secret appears in the log ($1)"; return; fi
  done
  ok "no secret in the log ($1)"
}
fresh() {
  docker rm -f vesta-ct >/dev/null 2>&1 || true
  docker run --rm "${PLATFORM[@]}" --entrypoint /bin/rm -v "$WORK:/w" "$IMAGE" -rf /w/data /w/config >/dev/null 2>&1 || true
  mkdir -p "$WORK/data" "$WORK/config"
}

echo "== 1. HA app, no Anthropic key yet, Telegram takeover off: the self-test, then the agent waits"
fresh
cat > "$WORK/data/options.json" <<EOF
{"ha_url":"http://homeassistant:8123",
 "kiosk_url":"http://e66a2348-villa-kiosk:8099","telegram_takeover":false,
 "log_level":"info",
 "ha_token":"$HATOKEN","telegram_bot_token":"$TGTOKEN"}
EOF
docker run -d --name vesta-ct "${PLATFORM[@]}" -e TZ=Asia/Bangkok \
  -v "$WORK/data:/data" -v "$WORK/config:/config" "$IMAGE" >/dev/null
if wait_log "agent start delayed" 90; then ok "started: banner, self-test, the agent waits"; else bad "the slot never reached its gate"; fi
has "deployment ha_app" && ok "banner: deployment ha_app" || bad "banner lacks deployment"
has "link Home Assistant: http://homeassistant:8123 · token set" && ok "banner: token set (value hidden)" || bad "banner lacks the HA token state"
for link in "Home Assistant" "HA MCP" "VESTA Kiosk" "Anthropic" "Telegram"; do
  has "self-test ${link}: (pass|fail|skipped)" && ok "self-test line: ${link}" || bad "no self-test line for ${link}"
done
has "self-test Telegram: skipped — \"Agent replies on Telegram\" is off" && ok "Telegram skipped, no call" || bad "Telegram not skipped"
[ -s "$WORK/data/host/selftest.json" ] && grep -q '"summary"' "$WORK/data/host/selftest.json" && ok "selftest.json written" || bad "selftest.json missing"
grep -qF "$HATOKEN" "$WORK/data/host/selftest.json" && bad "a secret in selftest.json" || ok "no secret in selftest.json"
has "time zone: Asia/Bangkok" && ok "banner: time zone from TZ" || bad "banner lacks TZ"
no_secret "slot"
[ -f "$WORK/config/skills/README.md" ] && [ -d "$WORK/data/agent" ] && ok "folders created" || bad "folders missing"
# The agent's UI (Home Assistant sidebar): running while the agent waits, reachable only
# through Home Assistant's Ingress gateway, and holding no secret.
wait_log "UI: listening on port 8095" 60 && ok "the UI runs while the agent waits" || bad "the UI did not start"
ui=$(docker exec vesta-ct python3 -c '
import urllib.request, urllib.error
try:
    urllib.request.urlopen("http://127.0.0.1:8095/api/policy", timeout=5); print("OPEN")
except urllib.error.HTTPError as e:
    print(e.code)' 2>&1)
[ "$(tail -1 <<<"$ui")" = "403" ] && ok "the UI refuses a process inside the container (not the Ingress gateway)" \
  || bad "the UI answered a local process: $(tail -1 <<<"$ui")"
# ⚠️ THE UI'S OWN PROCESS, BY ITS ARGUMENTS: this probe's command line contains the words too, and matching
# on a substring once read this probe's own environment — both checks below passed on the wrong process.
uienv=$(docker exec vesta-ct python3 -c '
import os
for pid in os.listdir("/proc"):
    try:
        args = open(f"/proc/{pid}/cmdline", "rb").read().split(b"\0")
        if pid != str(os.getpid()) and b"-m" in args and b"vesta_agent.ui" in args:
            print(open(f"/proc/{pid}/environ", "rb").read().replace(b"\0", b"\n").decode()); break
    except OSError:
        pass')
if [ -z "$uienv" ]; then bad "the UI process was not found"
elif grep -qF "$HATOKEN" <<<"$uienv" || grep -qF "$TGTOKEN" <<<"$uienv" || grep -q "SUPERVISOR_TOKEN" <<<"$uienv"; then
  bad "a secret in the UI's environment"
else ok "no secret in the UI's environment"; fi
grep -q "^VESTA_APP_VERSION=[0-9]" <<<"$uienv" && ok "the UI knows the app's version" \
  || bad "the UI process has no VESTA_APP_VERSION (the page cannot show the app's version)"
env_json=$(docker exec vesta-ct cat /run/vesta/agent-env.json)
grep -q '"VESTA_TELEGRAM_ENABLED": "false"' <<<"$env_json" && ! grep -qF "$TGTOKEN" <<<"$env_json" \
  && ok "Telegram token not exported" || bad "Telegram token exported with takeover off"
grep -qF "$KEY" "$WORK"/config -r 2>/dev/null && bad "a secret was written under /config" || ok "no secret under /config"
# ⚠️ A SKILL'S SCRIPT RUNS AS `vesta-skill`, AND THAT USER READS NO SECRET (security audit A3-1, 2026-12-25): the
# files that hold the tokens, s6's copy of the container's variables and the environment of every root process.
# The first line proves the probe ran as that user; each other line is a place it could open ("OPEN …" fails).
asuser=$(docker exec -u vesta-skill vesta-ct python3 -c '
import glob, os
print("UID", os.getuid(), "GROUPS", sorted(set(os.getgroups()) | {os.getgid()}))
places = ["/run/vesta/agent-env.json", "/run/vesta/sidecar.json", "/run/vesta/redact.json", "/data/options.json"]
places += glob.glob("/run/s6/container_environment/*") + ["/run/s6/container_environment/HOSTNAME"]
for pid in os.listdir("/proc"):
    try:
        if pid.isdigit() and os.stat("/proc/" + pid).st_uid == 0:
            places.append("/proc/%s/environ" % pid)
    except OSError:
        pass
for p in places:
    try:
        open(p, "rb").read(1); print("OPEN", p)
    except OSError:
        pass
for d in ("/run/vesta", "/config/agent", "/config/skills", "/data/agent", "/data/host"):
    if os.access(d, os.W_OK): print("WRITABLE", d)
print("DONE")' 2>&1)
grep -qx "UID 9583 GROUPS \[9583\]" <<<"$asuser" && ok "the image has the script user (vesta-skill, 9583, in no other group)" \
  || bad "no vesta-skill user 9583 in the image: $(head -1 <<<"$asuser" | cut -c1-200)"
if grep -qx "DONE" <<<"$asuser" && ! grep -qE "^(OPEN|WRITABLE) " <<<"$asuser"; then
  ok "the script user reads no token (/run/vesta, options.json, s6's variables, root's /proc) and writes none of the agent's folders"
else bad "the script user can reach: $(grep -E "^(OPEN|WRITABLE) " <<<"$asuser" | tr '\n' ' ' | cut -c1-400)"; fi
start=$(date +%s)
docker stop -t 30 vesta-ct >/dev/null
took=$(( $(date +%s) - start ))
code=$(docker inspect vesta-ct --format '{{.State.ExitCode}}')
[ "$took" -lt 30 ] && [ "$code" = "0" ] && ok "clean stop in ${took} s" || bad "stop took ${took} s, exit ${code}"

echo "== 2. README kept on restart"
# Written as root through a container, as Home Assistant's file editors do:
# the file was created by root inside the app.
docker run --rm "${PLATFORM[@]}" --entrypoint /bin/sh -v "$WORK/config:/config" "$IMAGE" \
  -c 'echo "edited by a person" > /config/skills/README.md'
docker start vesta-ct >/dev/null
wait_log "agent start delayed" 90 >/dev/null || true
docker stop -t 30 vesta-ct >/dev/null
[ "$(cat "$WORK/config/skills/README.md")" = "edited by a person" ] && ok "README not overwritten" || bad "README overwritten"

echo "== 2b. Live skills: a file added from Home Assistant is visible without a restart"
docker start vesta-ct >/dev/null
wait_log "agent start delayed" 90 >/dev/null || true
docker run --rm "${PLATFORM[@]}" --entrypoint /bin/sh -v "$WORK/config:/config" "$IMAGE" \
  -c 'mkdir -p /config/skills/pool-care && echo "# pool care" > /config/skills/pool-care/SKILL.md'
docker exec vesta-ct test -f /config/skills/pool-care/SKILL.md && ok "new skill visible in the running app" || bad "new skill not visible"
docker stop -t 30 vesta-ct >/dev/null

echo "== 3. HA app, nothing set: the app runs, the agent waits and says what it needs"
fresh
echo '{"ha_url":"http://homeassistant:8123","kiosk_url":"http://e66a2348-villa-kiosk:8099","telegram_takeover":false,"log_level":"info"}' \
  > "$WORK/data/options.json"
docker run -d --name vesta-ct "${PLATFORM[@]}" -v "$WORK/data:/data" -v "$WORK/config:/config" "$IMAGE" >/dev/null
wait_log "agent start delayed" 90 || true
[ "$(docker inspect vesta-ct --format '{{.State.Running}}')" = "true" ] && ok "the app keeps running" || bad "the app stopped"
has "anthropic_api_key is empty: the agent runs without its AI until it is set" && ok "clear message in the log" || bad "no message"
has "agent start delayed: Home Assistant not passing" && ok "the agent never started" || bad "the agent slot did not wait"
docker stop -t 30 vesta-ct >/dev/null

echo "== 4. Standalone: VESTA_OPT_* variables, no options.json"
fresh
docker run -d --name vesta-ct "${PLATFORM[@]}" \
  -e VESTA_OPT_HA_TOKEN="$HATOKEN" -e VESTA_OPT_KIOSK_URL=https://kiosk.example.test \
  -v "$WORK/data:/data" -v "$WORK/config:/config" "$IMAGE" >/dev/null
wait_log "agent start delayed" 90 && ok "standalone started" || bad "standalone did not start"
has "deployment standalone" && ok "banner: deployment standalone" || bad "banner lacks standalone"
has "link VESTA Kiosk: https://kiosk.example.test" && ok "option read from environment" || bad "VESTA_OPT_KIOSK_URL ignored"
no_secret "standalone"
docker stop -t 30 vesta-ct >/dev/null

echo "== 5. HA MCP sidecar: starts with a token, loopback only, answers the self-test"
# The options an 0.8.x install still holds for the removed external mode
# (decision D2), and 0.12.45's test-mode ones, are part of this run: they must change nothing.
fresh
cat > "$WORK/data/options.json" <<EOF
{"agent_mode":"stub","stub_heartbeat":false,"ha_url":"http://homeassistant:8123","ha_mcp_mode":"external",
 "ha_mcp_url":"http://127.0.0.1:9/mcp","kiosk_url":"http://e66a2348-villa-kiosk:8099","telegram_takeover":false,
 "log_level":"info","ha_token":"$HATOKEN"}
EOF
docker run -d --name vesta-ct "${PLATFORM[@]}" -v "$WORK/data:/data" -v "$WORK/config:/config" "$IMAGE" >/dev/null
wait_log "agent start delayed" 180 || true
has "self-test HA MCP: pass — ha-mcp [0-9.]+, [0-9]+ tools" && ok "HA MCP self-test passes against the sidecar" || bad "HA MCP self-test did not pass"
# /proc/net/tcp: port 9583 = 256F, listening = state 0A. 0100007F = 127.0.0.1.
tcp=$(docker exec vesta-ct cat /proc/net/tcp /proc/net/tcp6 2>/dev/null)
grep -qE ":256F [0-9A-F:]+ 0A" <<<"$tcp" && ! grep -qE "^ *[0-9]+: 0+:256F .* 0A" <<<"$tcp" \
  && grep -qE "0100007F:256F [0-9A-F:]+ 0A" <<<"$tcp" && ok "sidecar listens on 127.0.0.1 only" || bad "sidecar not loopback-only"
has "pypi.org" && bad "the sidecar called PyPI (update check not disabled)" || ok "no update check"
# ⚠️ THE SIDECAR ANSWERS ONLY AT ITS SECRET ADDRESS, NEW AT EACH START (security audit A3-1, 2026-12-25): it served
# at /mcp with no password, so any program in the container could make it act on the villa (a lock, a siren).
mcp_url() { docker exec vesta-ct python3 -c 'import json; print(json.load(open("/run/vesta/agent-env.json"))["VESTA_HA_MCP_URL"])'; }
MCPURL=$(mcp_url)
MCPSECRET=${MCPURL##*/mcp-}
grep -qE "^http://127\.0\.0\.1:9583/mcp-[0-9a-f]{64}$" <<<"$MCPURL" && ok "the sidecar's address ends in a random secret" \
  || bad "the sidecar's address is not secret: $(cut -c1-40 <<<"$MCPURL")"
open_door=$(docker exec -u vesta-skill vesta-ct python3 -c '
import json, urllib.request, urllib.error
body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26",
                   "capabilities": {}, "clientInfo": {"name": "container-test", "version": "1"}}}).encode()
for path in ("/mcp", "/mcp/", "/"):
    r = urllib.request.Request("http://127.0.0.1:9583" + path, body,
                               {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"})
    try:
        urllib.request.urlopen(r, timeout=10).read(); print("ANSWERED", path)
    except urllib.error.HTTPError as e:
        print("REFUSED", path, e.code)
    except OSError as e:
        print("UNREACHED", path, type(e).__name__)' 2>&1)
[ "$(grep -c "^REFUSED " <<<"$open_door")" = "3" ] && ok "the sidecar refuses a program that does not know its address (no siren, no lock, nothing)" \
  || bad "the sidecar answered without its secret address: $(tr '\n' ' ' <<<"$open_door" | cut -c1-300)"
docker restart -t 30 vesta-ct >/dev/null
sleep 5
for _ in $(seq 1 120); do
  docker exec vesta-ct python3 -c 'import socket; socket.create_connection(("127.0.0.1", 9583), timeout=1).close()' 2>/dev/null && break
  sleep 1
done
MCPURL2=$(mcp_url)
[ -n "$MCPURL2" ] && [ "$MCPURL2" != "$MCPURL" ] && ok "a new secret address at each start" || bad "the sidecar's address did not change at a restart"
MCPURL=$MCPURL2
# ⚠️ THE AGENT'S CALLS HAVE THE SHAPE OF THIS SERVER'S TOOL. The agent's tests check
# its ha_call_service arguments against a saved copy of the tool's input schema
# (agent-src/tests/fixtures); an HA MCP release that changes it fails here, before
# it can reach the Yellow. (0.9.1: a list where 8.5.0 takes one string, and the
# first approved action on the villa failed.)
# ⚠️ EVERY TOOL THE AGENT CALLS IS OFFERED BY THIS SERVER (villa, 2026-12-31: 0.12.615 asked for one that ha-mcp only
# offers when switched on; the tests' stand-in server had it).
NEEDED=$(docker exec -w /opt/vesta/agent vesta-ct /opt/vesta/agent/.venv/bin/python -c '
from vesta_shared.read_guard import PAGE_TOOLS, READ_ACTIONS, READ_TOOLS, WRITE_TOOLS
print(",".join(sorted(READ_TOOLS | WRITE_TOOLS | PAGE_TOOLS | set(READ_ACTIONS))))' 2>&1 | tail -1)
live=$(docker exec -i -e MCPURL="$MCPURL" -e NEEDED="$NEEDED" vesta-ct /opt/vesta/ha-mcp/bin/python - <<'EOF' 2>&1
import json, os, urllib.request
def post(body):
    r = urllib.request.Request(os.environ["MCPURL"], json.dumps(body).encode(),
                               {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"})
    return urllib.request.urlopen(r, timeout=10).read().decode()
post({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26",
      "capabilities": {}, "clientInfo": {"name": "container-test", "version": "1"}}})
raw = post({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
data = [l[5:] for l in raw.splitlines() if l.startswith("data:")]
tools = json.loads(data[0] if data else raw)["result"]["tools"]
names = {t["name"] for t in tools}
print("NOT OFFERED:", ",".join(sorted(set(os.environ["NEEDED"].split(",")) - names)) or "none")
print("FILE TOOLS:", ",".join(sorted(names & {"ha_list_files", "ha_read_file", "ha_write_file", "ha_delete_file"})) or "none")
print(json.dumps(next(t for t in tools if t["name"] == "ha_call_service")["inputSchema"], sort_keys=True))
EOF
)
grep -q "ha_get_state" <<<"$NEEDED" && grep -q "^NOT OFFERED: none$" <<<"$live" && ok "the server offers every tool the agent calls" \
  || bad "a tool the agent calls is not offered: $(grep "NOT OFFERED" <<<"$live") $(cut -c1-300 <<<"$NEEDED")"
grep -q "^FILE TOOLS: none$" <<<"$live" && ok "the server offers no tool that lists, reads, writes or deletes a file" \
  || bad "the server offers file tools: $(grep "FILE TOOLS" <<<"$live")"
# ⚠️ ONE WRITE OF A FILE, THE AUTOMATIONS PAGE'S (owner, 2027-01-02, decision 1): the server offers it to whoever knows its
# address, so the image's own clients are asked for it: only the page's may, and only for a package file's automations.
# Its second write (owner's first delete, same day): the name of ONE automation, left unavailable once deleted, removed.
guard=$(docker exec -i -w /opt/vesta/agent vesta-ct /opt/vesta/agent/.venv/bin/python - <<'EOF' 2>&1 | tail -1
from vesta_shared.ha_client import McpClient
from vesta_shared.read_guard import PAGE_TOOLS
asked = []
class Session:                                  # stands where the server is: what reaches it was let through
    def call_raw(self, name, args):
        asked.append(name)
        return {"content": []}
ok = {"yaml_path": "automation", "file": "packages/x.yaml", "action": "replace", "content": "[]"}
def sent(args, tool="ha_config_set_yaml", **kw):
    asked.clear()
    try:
        McpClient(session=Session(), **kw).tool(tool, args)
    except Exception:
        pass
    return bool(asked)
def removed(what, **kw):
    return sent({"entity_id": what}, "ha_remove_entity", **kw)
print("GUARD:", PAGE_TOOLS == {"ha_config_set_yaml", "ha_remove_entity"}, sent(ok, packages=True), sent(ok), sent(ok, write=True),
      sent({**ok, "file": "configuration.yaml"}, packages=True), sent({**ok, "yaml_path": "shell_command"}, packages=True),
      "NAME:", removed("automation.x", packages=True), removed("automation.x"), removed("automation.x", write=True),
      removed("lock.x", packages=True), removed(["automation.x"], packages=True))
EOF
)
[ "$guard" = "GUARD: True True False False False False NAME: True False False False False" ] && ok "only the Automations page may write: a package file's automations, and the name of one deleted" \
  || bad "who may write a package file: $guard"
saved=$(python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1])), sort_keys=True))' \
        "$(dirname "$0")/../agent-src/tests/fixtures/ha_mcp_ha_call_service.schema.json")
[ "$(tail -1 <<<"$live")" = "$saved" ] && ok "ha_call_service takes the arguments the agent's tests check" \
  || bad "ha_call_service's input schema changed in this HA MCP: update agent-src/tests/fixtures and the agent — $(tail -3 <<<"$live" | cut -c1-400)"
no_secret "sidecar"
logs5=$(docker logs vesta-ct 2>&1)
grep -qF -e "$MCPSECRET" -e "${MCPURL##*/mcp-}" <<<"$logs5" && bad "the sidecar's secret address appears in the log" || ok "the sidecar's secret address is not in the log"
start=$(date +%s); docker stop -t 30 vesta-ct >/dev/null; took=$(( $(date +%s) - start ))
has "ha-mcp stopped cleanly" && [ "$took" -lt 30 ] && ok "sidecar stopped cleanly after the agent (${took} s)" || bad "sidecar stop (${took} s)"

echo "== 6. The VESTA Agent itself, in this image, against a fake villa"
# The real engine and its starter skills, started directly (the slot's gate
# wants Home Assistant to pass, and a CI run has none): its
# settings from the environment contract, its folders under /tmp, the fake
# villa of tests/fake_remote.py on the host network (HA MCP, the Kiosk).
FAKE_PORT=18080
python3 "$(dirname "$0")/fake_remote.py" "$FAKE_PORT" >/dev/null 2>&1 &
FAKE_PID=$!
sleep 1
docker rm -f vesta-ct >/dev/null 2>&1 || true
docker run -d --name vesta-ct "${PLATFORM[@]}" --network host --entrypoint /opt/vesta/agent/.venv/bin/python \
  -w /opt/vesta/agent \
  -e ANTHROPIC_API_KEY="$KEY" -e VESTA_HA_MCP_URL="http://127.0.0.1:${FAKE_PORT}/mcp" \
  -e VESTA_HA_URL="http://127.0.0.1:${FAKE_PORT}" -e VESTA_HA_TOKEN="$HATOKEN" \
  -e VESTA_KIOSK_URL="http://127.0.0.1:${FAKE_PORT}" -e VESTA_KIOSK_TOKEN="kiosk-TOKEN-123456" \
  -e VESTA_TELEGRAM_ENABLED=false -e VESTA_TELEGRAM_BOT_TOKEN="$TGTOKEN" \
  -e VESTA_SKILLS_DIR=/tmp/skills -e VESTA_AGENT_CONFIG_DIR=/tmp/agent-config -e VESTA_DATA_DIR=/tmp/agent-data \
  -e TZ=Asia/Bangkok "$IMAGE" -m vesta_agent >/dev/null
if wait_log "Acting on the villa is OFF" 120; then ok "the VESTA Agent started"; else bad "the VESTA Agent did not start"; fi
hasf "Starter skills copied to the skills folder (first start): alert-desk, investigate, preventive-maintenance, proposals, reports, roi-energy, villa-concierge" \
  && ok "starter skills seeded once" || bad "starter skills not seeded"
hasf "Skills: alert-desk, investigate, preventive-maintenance, proposals, reports, roi-energy, villa-concierge" && ok "seven skills loaded" || bad "skills not loaded"
hasf "VESTA Kiosk: agreement 1" && ok "Kiosk agreement checked" || bad "Kiosk not checked"
hasf "HA MCP: 2 tools on the server" && ok "HA MCP read through the client" || bad "HA MCP not read"
hasf "Telegram: off" && ok "Telegram off: nothing sent" || bad "Telegram not off"
docker exec vesta-ct test -f /tmp/agent-config/policy.yaml && docker exec vesta-ct test -f /tmp/skills/.seeded \
  && ok "policy.yaml and the seed marker written" || bad "config not seeded"
# who is who and each chat's language are the VESTA Kiosk's (0.12.442): the example names no chat and no language
docker exec vesta-ct sh -c 'grep -q "^act_enabled: false" /tmp/agent-config/policy.yaml && ! grep -q "^languages:" /tmp/agent-config/policy.yaml && ! grep -q "^people:" /tmp/agent-config/policy.yaml' \
  && ok "the example policy ships empty" || bad "policy not empty"
# ⚠️ A SKILL'S SCRIPT, STARTED BY THE AGENT'S OWN CODE AS THE AGENT STARTS EVERY ONE (skills.run_script), IN THIS
# IMAGE (security audit A3-1, 2026-12-25). The agent's tests cannot switch user (they do not run as root); here the
# agent is root, as on the villa. The script says what it could do; each PROMISE line below is one thing checked.
probe=$(docker exec -i vesta-ct /opt/vesta/agent/.venv/bin/python - <<'EOF' 2>&1
import json, os, sys, textwrap
sys.path.insert(0, "/opt/vesta/agent")
from vesta_agent import config, skills
from vesta_shared.store import Store
s = config.load()
Store(s.store_path).db.close()                      # the agent's own store, made by root as on the villa
with open(os.path.join(s.out_dir, "old.json"), "w") as f:
    f.write("{}")                                   # a file a script wrote as root before this version
os.makedirs(os.path.join(s.out_dir, "voice"), exist_ok=True)   # where the agent leaves a voice message for its skill
folder = "/tmp/probe/probe-skill"
os.makedirs(folder + "/scripts", exist_ok=True)
open(folder + "/SKILL.md", "w").write("---\nname: probe-skill\ndescription: probe\n---\n")
open(folder + "/skill.yaml", "w").write("description: probe\nscripts:\n  probe.py: {}\n")
open(folder + "/scripts/probe.py", "w").write(textwrap.dedent("""
    import json, os
    def can(fn):
        try:
            fn(); return True
        except Exception:
            return False
    def store():
        from vesta_shared.store import Store
        st = Store(os.environ["VESTA_STORE"])
        st.db.execute("create table if not exists probe(x)"); st.db.execute("insert into probe values (1)"); st.db.commit()
    def siren():
        from vesta_shared.ha_client import McpSession
        try:
            McpSession(os.environ["VESTA_HA_MCP_URL"]).call_raw(
                "ha_call_service", {"domain": "siren", "service": "turn_on", "entity_id": "siren.probe"})
            return "CALLED"
        except Exception as e:
            return str(e)
    def reads():
        from vesta_shared.ha_client import McpSession
        return McpSession(os.environ["VESTA_HA_MCP_URL"]).list_tools()
    rules = os.path.dirname(os.environ["VESTA_POLICY"])
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    print(json.dumps({
        "uid": os.getuid(), "groups": sorted(set(os.getgroups()) | {os.getgid()}),
        "secret_names": sorted(k for k in os.environ if "TOKEN" in k or "KEY" in k or "SECRET" in k),
        "knows_server": "18080" in os.environ.get("VESTA_HA_MCP_URL", ""),
        "reads_agent_environ": can(lambda: open("/proc/%d/environ" % os.getppid(), "rb").read(1)),
        "writes_policy": can(lambda: open(os.environ["VESTA_POLICY"], "a").close()),
        "writes_limits": can(lambda: open(os.environ["VESTA_LIMITS"], "a").close()),
        "adds_rules_file": can(lambda: open(os.path.join(rules, "probe.yaml"), "w").close()),
        "writes_own_skill": can(lambda: open(os.path.join(here, "SKILL.md"), "a").close()),
        "writes_other_skill": can(lambda: open("/tmp/skills/alert-desk/scripts/desk.py", "a").close()),
        "adds_data_file": can(lambda: open(os.path.join(os.path.dirname(os.environ["VESTA_STORE"]), "probe"), "w").close()),
        "reads_policy": can(lambda: open(os.environ["VESTA_POLICY"]).read()),
        "reads_shared_code": can(lambda: __import__("vesta_shared.limits")),
        "writes_out": can(lambda: open("probe-out.json", "w").write("{}")),
        "rewrites_old_out": can(lambda: open("old.json", "w").write("{}")),
        "writes_beside_a_voice_message": can(lambda: open("voice/probe.wav", "wb").close()),
        "writes_store": can(store),
        "reads_villa": can(reads),
        "siren": siren(),
    }))
    os.symlink(os.environ["VESTA_POLICY"], "left-link")
"""))
sk = skills.parse_skill("probe-skill", folder)
code, out, err = skills.run_script(s, sk, "probe.py", [])
print("EXIT", code, err.replace("\n", " | ")[:600])
try:
    got = json.loads(out)
except ValueError:
    got = {}
want = {"uid": 9583, "groups": [9583], "secret_names": [], "knows_server": False, "reads_agent_environ": False,
        "writes_policy": False, "writes_limits": False, "adds_rules_file": False, "writes_own_skill": False,
        "writes_other_skill": False, "adds_data_file": False, "reads_policy": True, "reads_shared_code": True,
        "writes_out": True, "rewrites_old_out": True, "writes_beside_a_voice_message": True, "writes_store": True,
        "reads_villa": True}
for k, v in want.items():
    print("PROMISE" if k in got and got[k] == v else "BROKEN", k, json.dumps(got.get(k)))
print("PROMISE" if "refused" in str(got.get("siren")) else "BROKEN", "siren", str(got.get("siren"))[:200])
print("BROKEN left-link" if os.path.lexists(os.path.join(s.out_dir, "left-link")) else "PROMISE left-link")
rows = Store(s.store_path).db.execute("select count(*) from probe").fetchone()[0]    # the agent reads what it wrote
print("PROMISE" if rows == 1 else "BROKEN", "agent_reads_store", rows)
EOF
)
if [ "$(grep -c "^PROMISE" <<<"$probe")" = "21" ] && ! grep -q "^BROKEN" <<<"$probe" && grep -q "^EXIT 0" <<<"$probe"; then
  ok "a skill script runs as vesta-skill: no secret, no way to the rules, the skills or the server; its out folder, the store and its reads work; no siren"
else bad "a skill script as the agent starts it: $(grep -E "^(BROKEN|EXIT)" <<<"$probe" | tr '\n' ' ' | cut -c1-900) $(tail -3 <<<"$probe" | tr '\n' ' ' | cut -c1-300)"; fi
no_secret "agent"
start=$(date +%s); docker stop -t 30 vesta-ct >/dev/null; took=$(( $(date +%s) - start ))
hasf "Stopped"&& [ "$took" -lt 20 ] && ok "the agent stopped cleanly on SIGTERM (${took} s)" || bad "agent stop (${took} s)"
kill "$FAKE_PID" 2>/dev/null || true

echo "== 6b. The agent in the image: its libraries, its code, nothing else"
# The code and the libraries now come from different stages (the layer order
# that keeps updates small): check they met, and that tests and the old PDF
# browser stayed out.
got=$(docker run --rm "${PLATFORM[@]}" --entrypoint sh "$IMAGE" -c '
cd /opt/vesta/agent && .venv/bin/python -c "import vesta_agent, claude_agent_sdk, jinja2, aiohttp, yaml; print(\"IMPORTS\")"
test -f starter/shipped-skills.json && test -f starter/skills/reports/templates/report.html && echo STARTER
test ! -e tests && test ! -e README.md && test ! -e install.sh && echo CLEAN
command -v chromium-headless-shell chromium >/dev/null || echo NOBROWSER' 2>&1)
for w in IMPORTS STARTER CLEAN NOBROWSER; do
  grep -qx "$w" <<<"$got" && ok "agent image: $w" || bad "agent image: $w missing — $(tr '\n' ' ' <<<"$got" | cut -c1-600)"
done

# A stand-in agent mounted over the VESTA Agent, to exercise the slot's policy. The slot starts it only once
# Home Assistant and Anthropic pass: both are the fake villa (tests/fake_remote.py) on the host network.
FAKE_PORT=18080
python3 "$(dirname "$0")/fake_remote.py" "$FAKE_PORT" >/dev/null 2>&1 &
FAKE_PID=$!
sleep 1
mkagent() {  # mkagent <start command> <grace>
  mkdir -p "$WORK/agent"
  printf 'name: test-agent\nversion: "0"\nruntime: python\nstart: "%s"\nstop_grace_seconds: %s\n' "$1" "$2" \
    > "$WORK/agent/vesta-agent.yaml"
}
DEFAULT_OPTS='{"ha_url":"http://127.0.0.1:18080","ha_token":"ha-TOKEN-123456","anthropic_api_key":"sk-ant-KEY-123456","kiosk_url":"http://e66a2348-villa-kiosk:8099","telegram_takeover":false,"log_level":"info"}'
run_agent() {
  docker run -d --name vesta-ct "${PLATFORM[@]}" --network host -e VESTA_TEST_ANTHROPIC_URL="http://127.0.0.1:${FAKE_PORT}/v1/models?limit=1" \
    -v "$WORK/data:/data" -v "$WORK/config:/config" -v "$WORK/agent:/opt/vesta/agent:ro" "$IMAGE" >/dev/null
}

echo "== 7. Stop grace: an agent that needs 15 s to stop gets them, all within 30 s"
fresh; echo "$DEFAULT_OPTS" > "$WORK/data/options.json"
mkagent "trap 'echo saving; sleep 15; echo saved; exit 0' TERM; echo up; while :; do sleep 1; done" 20
run_agent
wait_log "[agent] up" 90 || true
start=$(date +%s); docker stop -t 30 vesta-ct >/dev/null; took=$(( $(date +%s) - start ))
has "\[agent\] saved" && [ "$took" -ge 15 ] && [ "$took" -lt 30 ] \
  && ok "agent finished its 15 s shutdown; container stopped in ${took} s" || bad "grace not honoured (${took} s)"

echo "== 8. Crash: restarted after 5 s, the app keeps running"
fresh; echo "$DEFAULT_OPTS" > "$WORK/data/options.json"
mkagent "echo boom; exit 3" 5
run_agent
wait_log "crash 2 of 5" 90 || true
has "exited with code 3 \(crash 1 of 5 allowed in 10 min\) — restarting in 5 s" && ok "first crash: restart in 5 s" || bad "no 5 s restart"
has "crash 2 of 5 allowed in 10 min\) — restarting in 10 s" && ok "second crash: restart in 10 s (doubling)" || bad "backoff not doubling"
[ "$(docker inspect vesta-ct --format '{{.State.Running}}')" = "true" ] && ok "container still running" || bad "container died"
docker stop -t 30 vesta-ct >/dev/null
kill "$FAKE_PID" 2>/dev/null || true

echo
if [ "$FAILED" = 0 ]; then echo "✅ container checks passed"; else
  echo "❌ container checks FAILED"; tail_log=$(docker logs vesta-ct 2>&1 | tail -30); echo "$tail_log"
  [ -n "${GITHUB_ACTIONS:-}" ] && echo "::error title=container_test last log lines::$(tr '\n' '|' <<<"$tail_log" | cut -c1-1500)"
fi
exit "$FAILED"
