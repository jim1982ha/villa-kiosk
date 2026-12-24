# VESTA Agent host image. Specification: docs/agent-host/SPEC.md (4.4, 9).
#
# CI passes the per-arch Debian base via BUILD_FROM, by digest.
#
# ⚠️ DEBIAN, NOT ALPINE: the Claude Agent SDK's bundled CLI is a glibc binary.
# ⚠️ `trixie`, NOT `latest` (owner, 2026-09-28): `latest` would move to the next
# Debian release on its own, and with it the system Python — the HA MCP server
# requires Python >=3.13,<3.15 (trixie ships 3.13).
#
# ⚠️ THE VERSIONS ARE NOT WRITTEN HERE. The base image's digest, HA_MCP_VERSION
# and the VESTA Agent's source come from agent-host/versions.json, which CI
# reads and the update check (tools/check_updates.py) moves forward; there are
# no defaults below, so an image can never be built from a stale number by
# accident. ⚠️ BY DIGEST (security audit, 2026-12-25): the tag `trixie` is
# whatever Home Assistant pushed last, a digest is one exact image. Its
# security patches now arrive when the update check moves the digest, no
# longer by themselves at the next build.
ARG BUILD_FROM
# ⚠️ NO NODE.JS (decision D3, 2026-09-30). The VESTA Agent is Python, and the
# Python Agent SDK's wheels bundle their own `claude` binary: nothing runs Node.

# ---- the HA MCP sidecar (SPEC 12) -------------------------------------------
# ⚠️ EXACTLY ONE RELEASE PER IMAGE, MOVED FORWARD AUTOMATICALLY. The version is
# versions.json's; the update check raises it when PyPI has a newer stable
# release, and every image then starts the sidecar and lists its tools in
# container_test.sh BEFORE it can be published — a past `mcp` SDK release
# broke mcp-proxy without warning (PLAN B4), and that test is what stops such
# a release reaching the Yellow. Built on the same base as the final image so
# the venv's Python is the one that runs it. `--only-binary`: a dependency that
# would need a compiler fails the build here instead of pulling a toolchain
# into the image (SPEC 4.4).
#
# ⚠️ INSTALLED FROM ha-mcp.lock, WITH CHECKSUMS (security audit, 2026-12-25).
# `pip install ha-mcp==X` fixed one version and took the 70 libraries it needs
# at whatever was newest that day. The lock (tools/check_updates.py --lock)
# names each with the checksums of its files, and `--require-hashes` refuses
# anything else. A lock made for another release than versions.json's stops
# the build here.
#
# ⚠️ THE IMAGE CARRIES THE COMPILED PYTHON OF WHAT A START LOADS (measured
# 2026-12-23, the image run as the Supervisor runs it). Every __pycache__ was
# removed from the image, so each start of the app compiled every module it
# loads from source and wrote it into the container, which is new at each
# start: the sidecar answered after 12.6 s, the UI after 5.4 s, the engine
# started at 15.4 s, and the compiling left 12 MB more in the processes
# (19 MiB on the app's memory figure). With the compiled files in the image:
# 6 s, 2 s, 8 s, for 39 MB more image (566 to 605 MB). Here: the compiled
# files of everything pip installed are dropped (52 MB, most never loaded),
# then ha-mcp's own package is compiled and one import of its entry point
# writes those of the libraries that import loads (18 MB). What the server
# loads later (5 MB of compiled files) is still compiled at each start.
FROM ${BUILD_FROM} AS ha-mcp
ARG HA_MCP_VERSION
COPY ha-mcp.lock /tmp/ha-mcp.lock
RUN test -n "${HA_MCP_VERSION}" || { echo "HA_MCP_VERSION is required (agent-host/versions.json)"; exit 1; } \
 && grep -q "^ha-mcp==${HA_MCP_VERSION} " /tmp/ha-mcp.lock || { echo "ha-mcp.lock is not for HA MCP ${HA_MCP_VERSION}: run agent-host/tools/check_updates.py --lock"; exit 1; } \
 && apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv \
 && rm -rf /var/lib/apt/lists/* \
 && python3 -m venv /opt/vesta/ha-mcp \
 && /opt/vesta/ha-mcp/bin/pip install --no-cache-dir --only-binary=:all: --require-hashes -r /tmp/ha-mcp.lock \
 && find /opt/vesta/ha-mcp -name __pycache__ -prune -exec rm -rf {} + \
 && /opt/vesta/ha-mcp/bin/python -m compileall -q /opt/vesta/ha-mcp/lib/python3*/site-packages/ha_mcp \
 && /opt/vesta/ha-mcp/bin/python -c "import ha_mcp.__main__"

# ---- the VESTA Agent's build inputs (SPEC 8) --------------------------------
# ⚠️ THE ORDER OF THIS FILE IS WHAT AN UPDATE COSTS THE YELLOW. Home Assistant
# downloads only the layers that changed, and a changed layer rebuilds every
# layer after it. So the final image stacks what changes least first: Debian,
# the agent's apt packages, the HA MCP server, the agent's libraries, the host,
# and the agent's own code LAST. Before 0.9.2 the code came first and every
# release re-sent ~840 MB of 1.1 GB for a few kilobytes of change.
# This stage splits the agent's source with its manifest (vesta_host.manifest
# build-inputs): /inputs/install (the `install` command and only its
# `install_files`), /inputs/packages.txt, and /src (the code). Docker compares
# COPY sources by content, so an unchanged install input or package list keeps
# the layers built from it, whatever else changed.
# It also compiles the agent's own packages (see the note on compiled Python
# above): the compiled files travel in the same layer as their source, under
# the paths the image runs them from. `unchecked-hash`: never compared with
# the source's date, which a COPY may change. Skills are not packages and are
# left alone.
FROM ${BUILD_FROM} AS agent-inputs
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-yaml \
 && rm -rf /var/lib/apt/lists/*
COPY rootfs/opt/vesta/host /opt/vesta/host
COPY agent-src /src
RUN set -e; mkdir -p /inputs/install; : > /inputs/packages.txt; \
    if [ -f /src/vesta-agent.yaml ]; then \
      PYTHONPATH=/opt/vesta/host python3 -m vesta_host.manifest build-inputs /src/vesta-agent.yaml /src /inputs; \
    fi; \
    rm -rf /src/README.md /src/tests; find /src -name __pycache__ -prune -exec rm -rf {} +; \
    for pkg in /src/*/__init__.py; do \
      if [ -f "$pkg" ]; then python3 -m compileall -q --invalidation-mode unchecked-hash \
        -s /src -p /opt/vesta/agent "$(dirname "$pkg")"; fi; \
    done

# ---- the VESTA Agent's libraries --------------------------------------------
# Its manifest's `install` runs HERE, in a virtualenv inside its folder, on the
# same base as the final image — so anything it builds is built once, in CI,
# and nothing is installed on the Yellow. The slot puts that virtualenv first
# on the agent's PATH (vesta-agent-slot). The compiled files pip writes stay
# (6 MB, in a layer that changes only with the agent's requirements).
FROM ${BUILD_FROM} AS agent
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY --from=agent-inputs /inputs/install /opt/vesta/agent
WORKDIR /opt/vesta/agent
RUN set -e; python3 -m venv .venv; \
    if [ -s install.sh ]; then PATH="/opt/vesta/agent/.venv/bin:$PATH" sh install.sh; fi

FROM ${BUILD_FROM}

# python3: runs the host and the virtualenvs the two stages above
# built (the VESTA Agent's in its own folder, the HA MCP sidecar's). python3-yaml: the host reads the
# agent manifest (the host itself uses nothing else outside the standard
# library). No compilers here — anything that needs one is built in a separate
# stage (SPEC 4.4).
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv python3-yaml ca-certificates \
 && rm -rf /var/lib/apt/lists/*

RUN python3 --version

# The agent's `system_packages` (its manifest): what it needs from Debian in the
# image it RUNS in, checked as package names by vesta_host.manifest (SPEC H2);
# none listed, nothing installed. Installed here, never at run time on the Yellow.
COPY --from=agent-inputs /inputs/packages.txt /tmp/agent-packages.txt
# $pkgs is a LIST of package names, split on purpose (one apt argument each).
# hadolint ignore=SC2086
RUN set -e; pkgs=$(cat /tmp/agent-packages.txt); rm /tmp/agent-packages.txt; \
    if [ -n "$pkgs" ]; then \
      apt-get update && apt-get install -y --no-install-recommends $pkgs && rm -rf /var/lib/apt/lists/*; \
    fi

COPY --from=ha-mcp /opt/vesta/ha-mcp /opt/vesta/ha-mcp
COPY --from=agent /opt/vesta/agent/.venv /opt/vesta/agent/.venv

COPY rootfs /
# ⚠️ THE SHAPE, NOT A LIST OF PATHS — as in the VESTA Kiosk Dockerfile: git
# stores rootfs files as 0644, and an s6 `run` script that is not executable
# builds green and fails only on the device.
RUN find /etc/s6-overlay/s6-rc.d -name run -exec chmod a+x {} + \
 && chmod a+x /usr/bin/vesta-entrypoint /usr/bin/vesta-agent-slot /usr/bin/vesta-agent-ui /usr/bin/vesta-selftest /usr/bin/vesta-sidecar \
 && python3 -m compileall -q --invalidation-mode unchecked-hash /opt/vesta/host

# ---- security audit A3-1 (2026-12-25): the user a skill's script runs as -----
# ⚠️ A SKILL'S SCRIPT IS NEVER ROOT. The agent (root, like every s6 service here) starts each script as this
# unprivileged user (agent-src/vesta_agent/script_user.py): no login, no home, in no other group. ⚠️ THE NUMBER IS
# FIXED: the files it owns under /data (the skill store, the out folder) outlive the image, so a number that moved
# with a rebuild would leave them to a stranger. Here, after the host's files, so the layer changes only with them.
RUN groupadd --gid 9583 vesta-skill \
 && useradd --uid 9583 --gid 9583 --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin vesta-skill

# The VESTA Agent's own code, LAST: the one layer most releases change.
COPY --from=agent-inputs /src /opt/vesta/agent

# The start banner and the environment contract read these. VESTA_INSTANCE is
# per channel: CI passes `prod` from main and `dev` from any other branch.
ARG BUILD_VERSION=dev
ARG BUILD_INSTANCE=dev
ARG HA_MCP_VERSION
ENV VESTA_HOST_VERSION=${BUILD_VERSION} \
    VESTA_BUILD_INSTANCE=${BUILD_INSTANCE} \
    VESTA_HA_MCP_VERSION=${HA_MCP_VERSION}

# ⚠️ s6 WAITS 3 s FOR A SERVICE TO STOP BY DEFAULT, then kills it. The agent is
# promised stop_grace_seconds (up to 22 s, see vesta-agent-slot) and the
# sidecar 3 s after it, all inside the Supervisor's 30 s `timeout`.
ENV S6_SERVICES_GRACETIME=27000 \
    S6_KILL_GRACETIME=2000
LABEL \
  io.hass.name="VESTA Agent" \
  io.hass.description="Host for the VESTA Agent (Claude Agent SDK)" \
  io.hass.type="addon" \
  io.hass.version="${BUILD_VERSION}"

# No CMD/ENTRYPOINT: the base image's /init (s6-overlay) starts the services
# registered under rootfs/etc/s6-overlay/s6-rc.d/.
