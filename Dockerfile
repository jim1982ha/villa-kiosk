# Two stages: build the Vite SPA with Node, then serve the static output with
# nginx on the HA base image (s6-overlay v3 supervises nginx; Ingress fronts it).
# CI passes the per-arch base via BUILD_FROM; the default keeps a plain
# `docker build` working for local testing.
#
# Both this default and node:24-alpine below are floating tags, not pinned
# digests — a deliberate choice, not an oversight: it means every build picks
# up HA's/Node's current security patches automatically, at the cost of
# builds not being byte-for-byte reproducible (a `latest` update could
# silently change what ships). Revisit only if that trade-off stops being
# the right one for this project.
ARG BUILD_FROM=ghcr.io/home-assistant/amd64-base:latest

# ---- build the static SPA -------------------------------------------------
# Pin this stage to the BUILD platform (the CI runner / your machine), not the
# target arch: the output is arch-neutral static JS/HTML, so even when we build
# an arm64 image the heavy Babylon/tsc compile runs natively instead of under
# slow QEMU emulation. node:24 ships npm 11 (matches package-lock.json).
FROM --platform=${BUILDPLATFORM:-$TARGETPLATFORM} node:24-alpine AS build
WORKDIR /app
# Install deps first so this layer caches across code edits.
#
# `npm ci`, and CI runs the same: the committed lockfile exactly, or a failure.
# For 180 releases this line was `npm install` because `npm ci` "failed on the
# runner and nowhere else" — it did, and the reason was never the runner: the
# lockfile was written under a developer-machine `legacy-peer-deps=true`
# (~/.npmrc) that neither the runner nor this build stage had, so both quietly
# rewrote it and `npm ci` rightly refused it. .npmrc now pins that setting for
# every machine (2.496.209). ONE resolver on both paths: do not switch either
# side alone.
COPY package.json package-lock.json .npmrc ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# ---- serve it behind Home Assistant Ingress -------------------------------
FROM ${BUILD_FROM}

# nginx serves the static build; python3 + aiohttp run the token-injecting
# Supervisor proxy (supervisor-proxy.py). /run/nginx holds the pid/temp files.
# `vesta` is the unprivileged account the proxy runs as (2.496.208) — see the
# s6 run script for what it needs and why root was the wrong default. No home,
# no shell, no password: it exists only to own /data and the loopback socket.
#
# aiohttp is the version proxy-requirements.txt names, the one CI tests the
# proxy against, and no longer Alpine's py3-aiohttp of the day. Ready-built
# wheels only (nothing is compiled, so no build tools), every file checked
# against its hash; pip is there for this one step and removed in the same
# layer, and the requirements file is lent to the step, never copied in.
# The wheels' compiled parts carry their debug symbols (6.7 MB against
# Alpine's 1.9 MB): stripped here, as Alpine strips its own packages.
RUN --mount=type=bind,source=proxy-requirements.txt,target=/tmp/proxy-requirements.txt \
    apk add --no-cache nginx python3 \
 && apk add --no-cache --virtual .install-only py3-pip binutils \
 && pip install --no-cache-dir --break-system-packages --root-user-action=ignore \
      --require-hashes --only-binary=:all: -r /tmp/proxy-requirements.txt \
 && find /usr/lib/python3*/site-packages -name '*.so' -exec strip --strip-unneeded {} + \
 && apk del --no-cache .install-only \
 && python3 -c "import aiohttp" \
 && mkdir -p /run/nginx \
 && adduser -D -H -s /sbin/nologin -g "supervisor-proxy" vesta

# Our nginx config, the Supervisor proxy, and the s6 services that run them.
COPY rootfs /
# ⚠️ THE SHAPE, NOT A LIST OF PATHS. git stores every rootfs file as 0644,
# including both s6 `run` scripts, so this chmod is load-bearing — and it used
# to enumerate its targets by hand. Add a third longrun, forget to add its path
# here, and the image builds green, the push succeeds, the manifest syncs, HA
# offers the update, and s6 fails to exec the script on the wall. No build-time
# signal anywhere. .gitignore already records this exact lesson for a different
# file: "THE PATTERN, NOT ONE FILE. A negation naming one file is a negation
# somebody has to remember."
RUN find /etc/s6-overlay/s6-rc.d \( -name run -o -name finish \) -exec chmod a+x {} + \
 && chmod a+x /usr/bin/supervisor-proxy.py /usr/bin/vesta-service-finish

# The compiled SPA from the build stage.
COPY --from=build /app/dist /var/www

# Healthy = nginx reached the proxy and it answered (/healthz). Docker marks
# the container unhealthy after 3 misses, and the Supervisor's watchdog — when
# the owner turns it on — restarts an unhealthy add-on. A dead proxy is a 502
# and a hung one times out, so both count. Inside the container, so it works
# with the 8099 host port unmapped.
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
  CMD wget -q -T 8 -O /dev/null http://127.0.0.1:8099/healthz || exit 1

LABEL \
  io.hass.name="VESTA" \
  io.hass.description="3D Home Assistant villa dashboard served via Ingress" \
  io.hass.type="addon"
# Note: the add-on version is the single source of truth in config.yaml; the
# Supervisor reads it from there, so it is intentionally NOT duplicated here.

# No CMD/ENTRYPOINT: the base image's /init (s6-overlay) starts the nginx
# longrun service registered under rootfs/etc/s6-overlay/s6-rc.d/.
