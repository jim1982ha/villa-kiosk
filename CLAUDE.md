# CLAUDE.md (agent-dev: the VESTA Agent)

This branch holds only the VESTA Agent (`agent-host/`, `vesta-agent/`). The VESTA Kiosk and the project's shared
rules live on **`dev2`**: read `git show origin/dev2:CLAUDE.md` and `git show origin/dev2:rules/RULES.md` before work that touches the owner, the villa's system, wording or git. The Agent's own hard rules are
in `agent-host/CLAUDE.md`.

## Branches

All Agent work is committed on `agent-dev`. Never commit or push to `main`: CI writes `vesta-agent-dev/` there.
Once per clone: `git config core.hooksPath tools/hooks` (refuses commits and pushes to main).

## Commands

Python is `agent-host/.venv/bin/python` (3.13, gitignored; there is no `python` on this machine; a helper's work
folder has no `.venv`: use the main folder's by its full path; rebuild:
`uv venv --python 3.13 agent-host/.venv` then install `pyyaml pytest pytest-xdist ruff -r agent-host/agent-src/requirements.txt`).

```bash
PY=agent-host/.venv/bin/python
$PY agent-host/tools/release.py gates               # the gates CI runs before building the image (CI only)
(cd agent-host/agent-src && ../.venv/bin/python -m pytest tests/test_x.py -q)   # one test file
$PY agent-host/tools/release.py ship -F msg.txt     # release
```

**Release:** a reviewer sub-agent first checks the staged diff against the owner's words (dev2's `rules/REVIEW.md`).
Then write the changelog note (what the owner will see, plain words), stage what ships by name, and run
`ship -F msg.txt --entry note.md`: it adds the note under the next `## x.y.z` at the TOP of `vesta-agent/CHANGELOG.md`,
and that heading IS the version, the only version and the only change list.
It writes the version, runs the quick checks (seconds), commits, pushes `agent-dev`, follows the commit's CI run and waits
for the store: exit 0 = published, 1 = CI failed (the failed step is named), 3 = pushed but not published yet, 2 =
refused. The tests run once, in CI: never run `gates` or the whole suite locally before a ship; run
`$PY agent-host/tools/release.py tests`, which picks the test files naming a file you changed or a file that uses it
(owner, 2026-11-11), stops after 20min, and leaves a stamp: `ship` refuses until that run is green for the files as
they stand (retro, 2026-12-25). They run as if 400 days later (`tests/later/`), CI on today's date: date a sample record from
now, never by hand. Run tests in the foreground; never end a turn waiting on a background run.

**The gates** (listed once, in `release.py`): the Kiosk is untouched (`check_isolation.sh`), the app manifest
(`check_manifest.py`), no word of one villa in a tracked file (`check_villa_words.py`: hashes, never the words), the workflow files read
(`check_workflows.py`),
ruff (compile + undefined names) on the agent's code, no test reading the code's text (`inspect.getsource`), and pytest (`agent-src/tests`, plus the
host's Kiosk-agreement and release smoke tests). CI then starts each built image as the Supervisor would
(`container_test.sh`). A new test checks behaviour a person sees, never wording or source text; no test of a fake.

Commit messages: a subject of 72 characters at most, then a blank line and the detail.
