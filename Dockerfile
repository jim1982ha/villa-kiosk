# Two stages: build the Vite SPA with Node, then serve the static output with
# nginx on the HA base image (s6-overlay v3 supervises nginx; Ingress fronts it).
#
# THE BASE IMAGES ARE NAMED BY THEIR CONTENT (the @sha256 digests below), HERE
# AND NOWHERE ELSE (security audit, 2026-12-25, X2-7). They were moving tags
# (`amd64-base:latest`, `node:24-alpine`), so every build took whatever the
# tag pointed at that day: a base image changed upstream, by its owner or by
# someone else, went into the next release unseen, and two builds of one
# commit could differ. A digest names one exact image: the registry cannot
# hand out another under it.
#
# The price: the base no longer moves by itself. To take a newer base, read
# the tag's digest and replace it below, one line per image:
#   docker buildx imagetools inspect ghcr.io/home-assistant/amd64-base:3.24
#   docker buildx imagetools inspect ghcr.io/home-assistant/aarch64-base:3.24
#   docker buildx imagetools inspect node:24-alpine
# (the first "Digest:" line of each), then build and start the image. The
# packages added on top (nginx, python3) are still Alpine's newest for that
# release at each build, and CI still starts the image before publishing.
#
# One base per architecture, picked by the platform being built (TARGETARCH:
# amd64 or arm64), so a plain `docker build` and CI read the same lines; only
# the stage that is used is downloaded.
FROM ghcr.io/home-assistant/amd64-base:3.24@sha256:d4d8bc2b0b4b6158a2c8c863f2a4d20e84d98f829724bf34c3b165f8e3cee33f AS base-amd64
FROM ghcr.io/home-assistant/aarch64-base:3.24@sha256:c1c5c5d83c7b5e75489c0751da127b07314fcf1984c99e24d0dbbe5f1184b4e5 AS base-arm64

# ---- build the static SPA -------------------------------------------------
# Pin this stage to the BUILD platform (the CI runner / your machine), not the
# target arch: the output is arch-neutral static JS/HTML, so even when we build
# an arm64 image the heavy Babylon/tsc compile runs natively instead of under
# slow QEMU emulation. node:24 ships npm 11 (matches package-lock.json).
FROM --platform=${BUILDPLATFORM:-$TARGETPLATFORM} node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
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
FROM base-${TARGETARCH}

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
