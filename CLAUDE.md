# CLAUDE.md

VESTA: a 3D villa kiosk shipped as a Home Assistant add-on (React + TypeScript + Babylon.js, served by nginx with a
small Python proxy, `rootfs/usr/bin/supervisor-proxy.py`). Path alias `@/*` → `src/*`.

## Commands

```bash
npm run dev                  # https://localhost:5173
npm run build                # tsc -b + vite build: run before calling a change done
npm test                     # every oracle; one: node --no-warnings --import ./tests/consistency/register.mjs --test tests/oracles/x.mjs
npm run test:proxy           # the proxy's rules (Python, needs aiohttp: proxy-requirements.txt, the image's version)
npm run test:hard-rules      # nothing villa-specific, no internet dependency
npm run gates                # build + the three above: what CI runs before the image's start-up test
npm run ship -- -F msg.txt   # release (below)
npm run backport -- --owner-asked   # dev2 → main, only on the owner's word
```

The proxy's security suite is deliberately untracked: `python3 .scratch/security/security_test.py` after touching
the proxy (`ship` runs it when the proxy is staged). Never move it under `tests/`.

## Branches and releasing

- **`dev2`**: all Kiosk work, every contributor. **`main`**: the released add-on; it changes only by
  `npm run backport -- --owner-asked`, when the owner says so in that prompt. **`agent-dev`**: the VESTA Agent.
- The hooks refuse commits and pushes to `main` (`git config core.hooksPath tools/hooks` once per clone).
- **Release**: a reviewer sub-agent first checks the staged diff against the owner's words (`rules/REVIEW.md`). Then
  write the changelog note (what the owner will see, plain words), stage what ships by name, and run
  `npm run ship -- -F msg.txt --entry note.md`: it adds the note under the next `## x.y.z` at the top of
  `villa-kiosk/CHANGELOG.md`, and that heading is the version. Exit 0 means the
  store offers it; anything else is not shipped. CI runs every check before the image is built. Before `ship`, run
  `python3 tools/release.py tests`: it picks and runs the test files that name a file you changed (owner, 2026-11-11),
  and `ship` refuses until it is green for the files as they stand. Never the whole suite. They run as if 400 days
  later (`tests/later/`), CI on today's date: a sample record is dated from today (`tests/sample_dates.py`).
- Commit messages: a subject of at most 72 characters, a blank line, then the body.

## Hard rules

- **The siren needs a person.** No siren ever sounds without a person's own press made for that sounding (Approve on
  VESTA's request, the tablet's confirmation, the villa's own control). Silence, expiry or refusal is never a yes;
  stopping needs no one. Anything that could reach a siren counts, and a change touching one comes with a test.
- **Nothing villa-specific ships.** No entity id, room name, device count, dimension, per-site tuning or contract value
  in shipped code; derive from live data; empty defaults for user-editable lists (a seed resurrects deleted entries).
  Placeholders in comments and fixtures (`<domain>.<room>_window`). `tests/hard-rules.py` scans tracked files: stage a
  new file before relying on it. The villa's ids live in `.scratch/villa-site/` only.
- **No internet dependency.** The tablet may have only a LAN path to the villa: no CDN, webfont or remote asset.
  Before using a Babylon feature, check it does not fetch lazily (loading screen, default environment, lens flares,
  KTX2 defaults).
- **Never name the platform** in text a person reads: "the villa's system", never "Home Assistant" or "HA".

## Private folders

`docs/` (local, `.git/info/exclude`: the owner's bake pipeline, blueprint copies, ADRs) and `.scratch/` (gitignored:
villa data, the security suite, issue notes) never reach the repository. `tests/` is gitignored with tracked
exceptions: ask `git ls-files` / `git check-ignore -v`, never `.gitignore` or memory. Stage named files only.

Code that reads the 3D model's parts (rays, the landing, rooms, a device's meshes): `MODEL_PIPELINE.md` › What the
finished model holds.

## Rules

Every other standing rule (working with the owner, UI wording, cards, decided questions, Kiosk, villa system and Agent
code) is in `rules/RULES.md`, each said once. Read it before UI, text or villa-system work; a new rule goes there.
