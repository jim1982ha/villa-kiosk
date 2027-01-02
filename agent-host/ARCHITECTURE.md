# VESTA Agent — architecture notes and decisions

Moved out of `agent-host/CLAUDE.md` on 2026-10-13 (it is loaded on every turn; this is read on demand). The standing
owner rules are summarised there; their full entries, and every review's module map, are here.

## Original build method (SPEC milestones, done)
- Follow the milestones in SPEC section 16, in order.
- Plan first; after each milestone, stop and report: what changed, how it was tested, what is `skipped` and why.
- A check that cannot pass yet because a dependency does not exist (SPEC section 15) is reported as `skipped`, never faked.

## Verified facts (SPEC section 14)

Moved from vesta-agent/DOCS.md (the owner's Documentation tab) on 2026-09-29 —
internal engineering notes, not for the app's readers.

Checked on 2026-09-28 against the running system and upstream sources.

1. **HA MCP.** The installed app `81f33d0f_ha_mcp` is
   `homeassistant-ai/ha-mcp` 8.5.0 (PyPI `ha-mcp`, Python >=3.13,<3.15). HTTP
   mode: `ha-mcp-web`, configured by `HOMEASSISTANT_URL`, `HOMEASSISTANT_TOKEN`,
   `MCP_HOST`, `MCP_PORT`, `MCP_SECRET_PATH` (default `/mcp`),
   `HA_MCP_DISABLE_SETTINGS_UI`; transport streamable HTTP (stateless). The
   self-test's handshake against 8.5.0: pass, 77 tools.
2. **Hostnames.** An app's hostname is its slug with `_` → `-` (Supervisor
   `apps/model.py`): `e66a2348-villa-kiosk` (confirmed live),
   `e66a2348-villa-kiosk-dev2` (DEV2 installed). Home Assistant's container is
   `homeassistant`. **Confirmed on the HA Yellow** (0.5.1): the self-test from
   this app reached `http://homeassistant:8123/api/` (pass) and
   `http://e66a2348-villa-kiosk-dev2:8099` (reached; no agent interface yet).
3. **`map` and schema.** `- type: addon_config` + `read_only: false` is the
   current form (the `addon_config:rw` string is still converted). All schema
   types used are in the Supervisor's grammar (`apps/options.py`); `timeout`
   must be 10–300 s.
4. **Base image.** `ghcr.io/home-assistant/{arch}-base-debian`; tags `latest`,
   `trixie`, `bookworm` and dated ones. This app uses `trixie` (Python 3.13), by the digest in `versions.json`
   (`tools/check_updates.py` moves it). Every Python library of the image is installed from a lock file with
   checksums (`agent-src/requirements.lock`, `ha-mcp.lock`; the test job from `tests/requirements-dev.lock`).
5. **Claude Agent SDK (Python)** does not need Node.js: its per-architecture
   wheels bundle a native `claude` binary.
6. **Time zone.** The Supervisor sets `TZ` in every app container
   (`docker/app.py`); the host passes it to the agent unchanged. Confirmed on
   the HA Yellow: the app logged Home Assistant's own time zone.
7. **The Whisper app** (`core_whisper`) is reached at `core-whisper:10300`
   (fact 2's rule: slug `_` → `-`; Wyoming's port), on the Supervisor's
   internal network this app shares, so no `hassio_api`/`homeassistant_api`
   change. Measured on the villa 2026-10-22: with its language set to "auto"
   and asked over Wyoming WITHOUT a language, it detects the one spoken; Home
   Assistant's `/api/stt` refuses "auto" (415). Reached from this app: read the
   first voice message's log line ("Whisper directly", or "Whisper directly:
   <failure>").

## The agreement with the VESTA Kiosk (0.8.0)

`agent-host/rootfs/opt/vesta/host/agent-contract.json` is a COPY of the Kiosk's
`rootfs/usr/share/vesta/agent-contract.json` (dev2). `vesta_host.kiosk_contract`
reads it (its version); the self-test and `tests/fake_remote.py` use it. (The
test mode — the "stub" and its demo message — went in 0.12.46: the slot always
runs the VESTA Agent, after the self-test, once Home Assistant passes — never
waiting on Anthropic since 0.12.548: a rejected or missing key starts the agent
without its AI, said in the log; the UI runs from the start so the files can be prepared.) `tests/test_kiosk_contract.py` fails when the
copy and the Kiosk's file differ — when the Kiosk changes the agreement, copy
its file here and release the host; never edit one side alone.
`vesta_host.manifest` reads `vesta-agent.yaml` (slot, start banner, image
build); `vesta_host.host_state.HostState` is `/run/vesta/host.json`.

## The VESTA Agent in this repository (0.9.0)

`agent-src/` is the VESTA Agent's source (owner, 2026-09-30: no separate
repository for now). The image build installs it from its `vesta-agent.yaml`:
`install` in the agent stage, `system_packages` (Debian packages, checked as
package names) in the final stage. The separate-repository fetch was removed
from the workflow; `versions.json` still holds the empty `agent_repo` /
`agent_ref` the update check reads, until that question is decided.

Decisions of 2026-09-30 (owner):
- D1: the agent opens one Home Assistant websocket that only LISTENS
  (`vesta_critical_event`, `telegram_text`, `telegram_command`,
  `telegram_callback`, and the states of the villa's two lists of who gets the
  messages). Home Assistant stays the only receiver of the villa
  bot; the agent reads Telegram from those events and only sends.
- D2: no external HA MCP mode — the sidecar always (`ha_mcp_mode`,
  `ha_mcp_url`, `ha_mcp_secret`, `VESTA_HA_MCP_SECRET` removed; old stored
  values are ignored).
- D3: no Node.js in the image.
- D5: the "VESTA Agent" HA user is an administrator, Active, local-network
  login only. NOT login off: Home Assistant refuses the token of an inactive
  user (found on the Yellow, 2026-09-30).
- Skills live in `/config/skills` as files, each with a `skill.yaml`. A starter
  skill never edited there follows the release (fingerprints of every shipped
  version in `agent-src/starter/shipped-skills.json`; a test fails until a
  changed starter is recorded); an edited one is kept.
  0.12.157: a starter skill a later release ADDS reaches an older install (`skills.OFFERED`, .offered.json: the
  names an install was given; a deleted one stays deleted); a rewritten starter instruction sentence reaches the
  villa's instructions.md only where it still stands word for word (`config.INSTRUCTION_REWRITES`).
  0.12.160 (owner, 2026-10-11): in a CONVERSATION create_ticket only offers a fault (`state.ticket_offers`, button
  `button_data.TICKET`, `app._press_ticket`); jobs and alert hooks create at once. Never let the AI create one unasked.
  0.12.162: skill.yaml `command:` makes a skill run ONLY on its "/command" (intake.gate, Toolbox.gated) — investigate
  (/investigate). A chat answer is the text after the AI's LAST tool call (runner.Collector.answer).
  Review 32, 0.12.165: `fault_offers.FaultOffers` is a fault offer start to end (one per investigation `inv`, its page,
  shown once delivered, pressed within the caption limit); a Continue carries `invoked` and `inv`;
  `vesta_shared.messaging.TELEGRAM_CAPTION` is the one caption limit; `McpClient.history_cut` says a cut read.
- ⚠️ SKILLS BEFORE CODE (owner, 2026-10-01, mandatory): whatever a skill can
  define (report sections, thresholds, wording, routes, which scripts the model
  may run, which rules are VESTA alerts) lives in the skill, never in
  `vesta_agent/`. No threshold in code: a missing one is named, not guessed.
- Readings (0.12.0, docs/adr/0001, glossary GLOSSARY.md): a report's FIGURES are
  computed and checked; VESTA's READINGS are the AI's conclusions with its own
  numbers, marked, unchecked — do not reinstate the check on readings. AI jobs
  run only when policy.yaml `settings.jobs` names them. A starter skill's
  `villa.*` files are the villa's: kept by updates, not an edit.
- One module per job (architecture review, 0.11.0): `outcome.py` carries out
  every script result (all callers), `routing.py` decides every chat,
  `policy.py` is the one reader of policy.yaml, `status.py` the one reading of
  the agent's records. Architecture review 2026-10-06 (0.12.65): `delivery.py`
  is everything that reaches a chat and whether it did (`send` returns the id or
  None — never "Sent." for what did not arrive; a message on behalf of a job
  asked for in a chat is its result, job_notices); `script_run.py` runs and
  judges every skill command (AI, job, page: one verdict, one record);
  `tool_access` decides the AI's tools and `Toolbox.for_run(asker)` builds exactly
  them, names read off the built tools (`routing.Asker`: who the turn is for, one value made in `turn.Turns._run`). Tests use ONE Telegram stand-in,
  `tests/telegram_fake.py`, and ONE AI stand-in, `tests/ai_fake.py` (FakeAI). 0.12.66: the page is ES modules —
  `static/app.js` (entry: theme, tab clicks, `page.views`) imports
  `core.js` (shared state `page`, helpers, dialog, `go`), `costs.js`,
  `overview.js`, `rules.js`, `skills.js`; tests read them all with
  `helpers.page_js()` / `body_of()`. Every page change is written AND recorded
  by `UI.text_change` (rules, instructions, a skill's file) or
  `UI.folder_change`; Undo of any text uses one rule. A try's payload is
  `requests_box.try_request` / `try_of` on both sides.
  Second review, 0.12.67: `policy.FIELDS` is the one table of policy.yaml's
  settings (sections, the words the page and history use, what the forms edit,
  what a setup carries) — SECTIONS, policy_doc.FORM_KEYS, setup_copy's lists,
  history.WORDS and the page (form_schema "words"/"resets") read it.
  `skills.Script` is a skill's script (commands, words, job_only, this villa's
  off choice; `switch_command` writes villa.skill.yaml). Skill scripts: one day
  format and one "which day" rule (`vesta_shared.timeutil` day_label /
  day_time_label / villa_day), the meter's day features in
  `vesta_shared.daily` (no skill imports another skill's folder). Outcome
  carries a result out; `tickets.py` (Kiosk tickets) and `alert_buttons.py`
  (the ladder) are their own modules, `voice.py` the voice message. Tests: one
  builder `helpers.make_agent` / `make_skill`, stand-ins `ha_fake.FakeHA` and
  `kiosk_fake.FakeKiosk`. Page: one switch
  card, `core.toggleCard` (Rules › What the AI can use, Skills › What the AI may
  run; `.tool-grid.three`).
  Third review, 0.12.68: `policy.read_policy` reads the file ONCE — the values
  the agent uses and problems() come from the same pass (a value named is the
  default; a wrongly shaped section never crashes; device lists stay lenient on
  purpose); the configured siren's turn_off is an implied system action.
  `vesta_shared.params.live_params` (the alert desk now reads the villa's
  parameters, kept 10 min). villa-concierge has no action path of its own
  (catalogue.yaml, propose/execute/readback removed; SKILL.md names only what
  the skill offers — test). `store.Incident` names an incident's states; the
  store owns its SQL (test). Scheduler: one key per job, housekeeping beside the
  tick; runner's retry keeps `asked`; kv rows are dated and button records
  pruned.
  start_job answers whether the job still runs (never the AI's memory);
  Delivery keeps "typing…" while a job asked for in a chat runs.
  0.12.70: an AI job may declare `without_ai` code steps (skill.yaml): on any LLM problem
  app.run_without_ai still makes the report from its figures ("Made without the AI", why), each step
  needing the one before; the Costs tab lists it at no cost. Open Kiosk tickets follow their finding's
  current wording (tickets.repair → Kiosk.update_ticket).
  Fifth review, 0.12.77: `chat_jobs.ChatJobs` is a job asked for in a chat from start to
  end (never twice, its waiting message, typing, its end) — start_job and a report's button
  both use it; `job_steps.run` runs on_limit and without_ai alike (one-step list / list,
  stop at a failure, carry out what sends); `ai_down.offer` decides start / buttons / nothing
  when the AI cannot answer, `api_errors.AI_DOWN`; `tool_access.may_start_job` judges the
  offer AND the press; `routing.job_to`; `redact.scrub` is the one scrubber;
  `run_records` writes and reads a run's `who` and the without-AI record;
  `KnowledgePack.row/name_of`; facts.Ctx reads each thing once per run; the page's write
  methods are public (setup_copy uses only them — test); a device "on its way" is read again.
  Sixth review, 0.12.79: `siren.Siren` — every execution (actions `executed` hook) that
  turns the configured siren on records its stop time in State; `watch` stops it, a restart
  included. `ai_jobs.AiJobs` holds the reports (find, run, start, without the AI);
  `intake.gate` decides each Telegram message (pure) and `intake.resume_for` the
  conversation reset; `button_data` is the one table of button kinds (a/c/i/w), the press a
  lookup, "registered?" once (`policy.NOT_REGISTERED`). The run record (kinds, who, the
  without-AI record, `detail`) lives in `vesta_shared.agent_records` (run_records.py gone);
  the Costs rows are pruned together; a failed resume is one row. `Problems.close_incident`
  / `close_finding` close a source and what it owes, by its state. The page's
  `text_change` checks the version and the text by kind for every write (Undo, Import
  included); `tool_access.health` answers "is this skill working". ChatJobs keeps its
  tasks; `idle()` replaces polling in tests.
  Seventh review, 0.12.80: a script's result is built with `vesta_shared.result` (message
  with its incident for the buttons, fault, resolved, snapshot, settle, siren) — outcome reads
  fields, never the wording ("#N", the siren prompt's text); "Check: …" is the one fault note.
  Every script starts from `vesta_shared.script` (arguments + Context: client with one test seam
  --fixture-dir, pack, store — never invented —, params via live_params, ONE zone rule, day,
  now). A skill's settings: `vesta_shared.skill_settings.load` (the villa.<file> on top; lists
  added after, `first` keys before); thresholds live in each skill's settings file
  (`behaviour:`; params.BEHAVIOUR_DEFAULTS gone; a missing one is named). The night's ledger
  is `Problems.record_night`; `features.integration_down` is pure. The page's `api()` always
  gives reasons (`core.reasons`, `saveWith`). The host self-test reads the SSE stream by the
  SSE rule; tests/sse_samples.py holds it and the agent's reader to the same samples.
  Eighth review, 0.12.96 (the page): the page draws the agent's verdicts, never its own copy of a rule —
  `server.undoable` (the Page changes list and Undo), `status.figures` (the Overview's figures; FAILURE_KINDS),
  `tool_access.health` `line` (the skills list), `tool_access.switch_on` (a skill's "Switch … on", POST
  api/tools/on), POST api/jobs/missing (the banner's "Add them"). The Rules form says every tool switch true/false
  (`policy_doc.to_form`; `apply_form` writes the file's own shape back: absent means on, web search in settings).
  A skill's "When the skill runs" rows come as fields in display order. Tests of these go through HTTP
  (test_page_controls), not the page's source. places.py names every place once (titles and "Tab › Card").
  Ninth review, 0.12.101 (the page): every write, check, history row and Undo is `ui/changes.PageFiles` (no
  HTTP; the server and setup_copy call it); the page server reads policy.yaml through `changes.page_policy` (a
  broken file answers with its problems, never 500); Rules is one request (`GET api/rules`), Rules (file) asks for
  the file only, and `core.go` shows a failed tab's reasons. One file editor (`viewer.fileEditor`) for Rules (file)
  and a skill's files. Names on the server: the export's parts (`setup_copy.offer`), roles (`policy.ROLE_WORDS`),
  Page changes chips (`history.CHIPS`), top tabs (`places.TABS`, filled into index.html), a tab's section order
  (`places.ORDER`, drawn by `core.inOrder`). A table's column is named, never counted (`core.table` widths may be
  {width, cls}).
  Twelfth review, 0.12.115 (the chat path): `incident_thread.IncidentThread` is what each chat shows of an incident —
  one record per incident and chat (`state.incident_message`; incmsg:/inclast: migrated), `post` / `adopt` / `close`;
  `outcome.carry_out` settles before it posts (a "Need help" escalation kept its buttons). `chat_jobs.ChatJobs` owns a
  job asked for in a chat end to end: its turn (`turn`, `replied` from `_converse`), its waiting message
  (`JobNotices`, keyed by turn), its "typing…" (one loop per chat, started after the reply) and its result
  (`routing.Origin.job`, `Delivery.on_job_result`); Delivery only sends. `KnowledgePack.device_of` is the one device
  identity of every report section. `compose.say` is the one way a sentence reaches the report page.
  Thirteenth review, 0.12.116–0.12.117 (the skills' data path): a device's NAME on every page comes from
  `KnowledgePack.device_name` (the night check's stored `features.device_key` stays its own: it is a finding's
  identity; the to-do list matches tasks by entity). "Running" is `vesta_shared.daily.running_threshold` /
  `power_days` for the night check and roi-energy (the weekly page still uses reports.yaml's run_min_w: moving it is a
  skill-file change, the owner's call); the weekly page's power steps use `stats.step_index`, as the night check does.
  "New / still open" is `Problems.since`. A report's settings come through `script.Context.params`; the currency and
  the filtration pump are no longer defaulted in code (the 07:00-18:00 window still is: its home is a skill file,
  the owner's call). Rule ids another skill reads and a finding's detail are
  in `vesta_shared.result`. The clues and the one list live in `reports/scripts/playbook.py`, not facts.py.
  Fourteenth review, 0.12.118 (one AI turn): `turn.Turns` runs every AI turn — `chat_terms` / `job_terms` decide its
  tools (by who asks: `Origin.role`, `tool_access.SYSTEM` on schedule), brain, limit and record once; the runner takes
  a `tools.Kit` and those `Terms` and chooses nothing. Each run works in its own folder (`Settings.in_folder`: a job
  and its on_limit / without_ai steps share out/runs/NAME-TIME, a chat out/chats/ID). One "running" record:
  `ChatJobs.held` registers a scheduled job where it sends. A job name two skills declare: the second is switched
  off. The tests' FakeAI acts through the run's own tools (`run_["call"]`), refused like the real guard.
- People is the one list of where the agent posts (owner, 2026-10-10, 0.12.128): a message for a role goes to every
  chat listed with it (`Policy.chats_for`; a group is a negative id, a destination and never a person). The Chats card
  is gone; an older `chats:` is still read and moved into People by the page's next save. Every message leaves through
  `outcome.carry_out` (the AI's send_message too), every approval through `Approvals.ask` (copies kept as one
  IncidentThread, settled together). Rights per chat: a private chat is the person's role, a group listed for fm is fm.
  0.12.129: a listed group's MEMBERS inherit its role (`Policy.member`, the narrower when listed for both; 0.12.134:
  listed people too, whatever their own row — their row is their private chat) — the
  intake, a press and an approval's decide ask `member`, never `person`. A copy carries every role it went to its chat
  for (`outcome._deliveries` merges them); `posting.Poster.post` is the one way a copy is put in a chat (heading,
  send, thread). An unreadable policy.yaml keeps the last good rules; the siren's stop records the siren it turned on.
- Review 19, 0.12.142 (2026-10-10): `layout.py` is a message's layout — head / lead / body / status, kept as PARTS in the
  thread's record and rendered; nothing re-cuts a sent text (`layout.legacy` reads a record from before, once). A skill
  gives the status apart (`result.message(status=)`; the alert desk's `about()` returns text + status).
  `approvals.Approvals` is an approval request start to end: ask (every chat, lead kept), press (actions.decide checks
  and executes), a moving device recorded "moving" and followed — resumed at start — to one verdict (done / failed),
  expiry settled by housekeeping, and `now()` for the AI (every waiting request, decisions of the last 2 h, by
  `decided_name`). Who acts with which role: `Policy.member` and `Policy.knows_chat` only. Mute's leftovers: an
  incident "muted" counts as ended (`Incident.ENDED`), and Store / record_night keep Mute's old calls as no-ops for a
  skill edited before.
  Review 20, 0.12.143: `posting.Poster` puts one message in one chat (heading, parts laid out to the message's limit —
  a caption's 1,024 too —, send, thread record); Outcome and Approvals are both handed it, and Outcome gets `ask` at
  construction. `approvals.STATES` is the one table of a request's states and their words (pending, approved, moving,
  done, failed, blocked — the rules refused at the press —, refused, expired, unknown); the AI is told decisions by
  their time; `expire_approval` claims once; resume ends a request left "approved" by a stop. `layout.render` drops the
  head's oldest history first and never asks for a negative room. Tests press Approve through handle_callback and wait
  with `Approvals.idle()`.
  Review 21, 0.12.144: what is RECORDED is what is SHOWN. A copy's record keeps `settled` (decided) apart from `owed`
  (Telegram did not take the edit): `IncidentThread.catch_up` retries owed copies from housekeeping. `Approvals.resume`
  ends everything decided before this process's start; `ask` with no copy ends "undelivered". `approvals.STATES` holds
  the note under a request too (`note()`); `actions.decide` returns a state. Where an owner's request goes and who may
  press it are one answer, `Policy.may_approve_in`. A chat job and a scheduled run are recorded while they run and taken
  up at start (`ChatJobs.recover`, `Scheduler._cut`); a cancelled run keeps its record. `tests/helpers.restarted` stops
  and starts a real agent on the same records.
  Review 22, 0.12.146: "is it over" is judged by the RULE's own bad states — the critical_condition / critical_watchdog
  blueprints send `bad_states` (and `mode`, `still_true` on abandoned); `device_state.out_of` is the one "is it back".
  Owed copies are retried by DURATION (`OWED_FOR`), housekeeping runs every 30 s. A state finding that comes back
  within `AGAIN_DAYS` is reopened, never new. `state.RUNNING_JOB` marks a scheduled run delivered from Delivery.send.
  Review 23, 0.12.147: a reopened finding is its own occurrence (findings.reopened_day/_at/occurrences); every reader
  goes through `Problems.open_problems` and `again_title`. An incident back within `reopen_hours` reopens
  (`alert_watch.standing`: BACK); after Done the desk reads the device once (`seen_again`, `alert_watch.look`).
  Review 24, 0.12.148: an incident's runs are rows of their own to every reader (`store.incident_occurrences`); a
  returning problem reopens its OWN task and Kiosk fault (`Problems.reopen_task`, `ticket.reopen`); the heading's word
  comes from the notice's stage (`notice.HEAD_WORDS`). Mutation runs: `PYTHONDONTWRITEBYTECODE=1 python -B`.
  Review 25, 0.12.149: closed is not over — the desk's `still_there` after every Done and Kiosk close (reopen "still",
  or "VESTA cannot check this one"); a person's Kiosk reopening is kept (`Problems.reopened_in_kiosk`); a settled copy
  is retitled from the incident's state (`Notices.retitle`); a refused fm chat escalates at once and tells the owner.
- Review 26, 0.12.151 (with the Kiosk 2.496.323): a fault's step carries its `kind` (agent-contract.json
  `ticketUpdate`: reopened, retitled {title, was}, reading {title}; none = a status step) — neither side reads a note's
  first words (`kiosk.OLD_TITLE_NOTE` reads the old "Now: …" only). A title a person wrote stays (`person_titled`); a
  reopening is the Kiosk's "Reopen fault" step (`held_tickets` reopened_at/by); `still_there` says a silent device
  cannot be checked. Every Kiosk step records the profile (`by`) and the typed name (`who`).
- ⚠️ A MESSAGE'S FIRST AND LAST LINE (owner, 2027-01-02: "simplify the header to NOT include the roles in it, and add it
  inline in the footer"), in force over every "To:" and "(closed)" said below. First line: the title alone; an alert's is
  "#419-P1, New" (Existing, Escalation, Cleared, Closed: `message_layout.head_line`, `SHOWN_WORD`), a villa message that is
  over "…, Closed". Whom a message is shared with: on its last line, before its full stop, "New alert (Owner and FM)", and
  ONLY when it is shared with another role than its chat's (`message_format.shared_with`, the one rule;
  `status_words.with_recipients`, the one writer, every language; `split_recipients` reads it back); a message with no last
  line gets "Recipients: Owner and FM". A heading carries its chat's roles (`own`). The person is "by Jm", never "(Jm)"
  (`acted`, `by`). A first line no longer tells a message from an answer: a text in the shape is a `messaging.Headed`, kept
  through fit and split; a copy read from the store is drawn again from its parts (`layout.text_of`). Messages sent in the
  three older forms are still read, edited and struck. The tablet's story keeps "(to: Owner & FM)" on each step.
- Messages, 0.12.152 (owner, 2026-10-11; reviews 27–28): `vesta_shared/message_format.py` was the ONE shape of every
  alert and report (now message_layout, below) and the ONE style table (TELEGRAM) — another channel is another table; no other module names a style
  (test). An alert: `notice.heading` + `layout.render`; one incident = one picture in every chat
  (`IncidentThread.sync` after every result, buttons kept per copy). A report is titled as data (`title=`), the agent
  writes "To:" and its pages. 0.12.175 (owner, 2026-10-12, reversing the earlier "For:" choice for approvals): ONE
  layout for every message sent on its own — `layout.render` has one path, a message about no incident is headed by
  its title (approvals.TITLE, outcome.SIREN_TITLE, the engine's own; UNTITLED last) and "To:"; only an answer to the
  asker has no heading. `incident_tag` is "#N". Never reintroduce "For:" or a "-------" line.
  0.12.176 (owner, 2026-10-12: a critical alert must never depend on the agent): Home Assistant formats its own
  alerts with `agent-src/homeassistant/custom_templates/vesta_message.jinja` (the same layout in Telegram's HTML,
  included `ignore missing`) and falls back to its plain text whenever `sensor.vesta_message_layout`
  (`homeassistant/packages/vesta_message.yaml`) is not "ok" or Telegram refuses; test_ha_message_layout holds both to
  message_layout. Never make a blueprint's alert wait on the agent (option C was rejected for that reason).
  Architecture review, 2026-12-11: three modules, one job each. `vesta_shared/message_layout.py` is the ONE layout,
  both ways — written from parts (`document`, `framed` for an alert card and a villa message drawn again, `titled`,
  `pages`, `fill_to`) and read back into parts, older shapes included (`read_back`, `parts`, `split_head`,
  `bottom_at`) — and the style table (TELEGRAM, `telegram_entities`). `message_format` keeps the words (roles, STEPS,
  stage marks and words, acts and closes); `villa_files` the villa's values and the generated blocks of
  vesta_message.jinja and the two packages (`python -m vesta_shared.villa_files`). `vesta_agent/layout.py` keeps a
  thread's record parts and draws them through message_layout; `villa_messages.shape` reads through `read_back`. A
  name a released starter skill imports from message_format (document, for_the_ai, split_title, status_line) still
  imports from there (module `__getattr__`, test_shared_names).
  0.12.179: a blueprint gives a STAGE (vm_stage new / existing / closed), never the status words or icons: the jinja
  writes them from message_format's STAGE_ICONS and STAGE_WORDS (0.12.267: the press — vm_who, 'help', PRESSED — is
  no longer drawn there; an all-clear is 'closed' with no status; "To:" follows vm_priority).
- Architecture review 2026-10-13 (0.12.179): `command_request.Requests` is a command skill's request across its turns
  (web searches kept as records); `vesta_shared.periods` + `timeutil.lasting` are the investigation's kinds, words and
  durations for both skill folders. skill.yaml `modes` is retired.
  Review 2 of 2026-10-13 (0.12.180): `device_state.reading` is the one "does this device answer" ("unknown" answers
  without a value; only "unavailable" is a drop). skill.yaml `buttons` are the alert buttons — the engine passes the
  option, never the label to read back. `TurnResult.then` joins a follow-up turn (a rule per field, THEN); a reply's
  buttons are added up, never replaced.
  0.12.181 (owner, 2026-10-13): an alert says what it CLAIMS — the rules send `claim` (a template, true while what
  they reported holds) and `priority`; the desk renders the claim every tick and knows no blueprint by name. "To:" is
  ROLES only (`message_format.audience`), never a person's name. Telegram: bold titles, ONE quote block per section,
  an alert's history and status one block.
  Review 3 of 2026-10-13 (0.12.182): `message_layout.pages` cuts a too-long item into pieces, never "…" (no text is
  lost); a skill keeps room for `message_format.TO_LONGEST`, never a typed "To:" length.
  Review 4 of 2026-10-13 (0.12.183): a run's scripts know whether it may search the web (VESTA_WEB_SEARCH_ON); an
  investigation page needs a search when it is on. "[n]" is dropped by `messaging.uncited` (chat message, Kiosk fault).
  The night check has no typed threshold left (reconnect_days is the logbook read AND the rule's window).
  0.12.184 (owner, 2026-10-13): a proposal is answered with /proposal accept|later|ignore N — the `proposals` starter
  skill (a command skill, like investigate), the owner only (VESTA_ASKER: a run's scripts know who asks). The owner
  REJECTED buttons in the page and a message per proposal ("bloating"): do not propose them again.
  Review 5 of 2026-10-13 (0.12.186): an open incident's records outlive records_days (State.prune open_incidents);
  `skills.when_it_runs` is the page's trigger rows; `actions.related_entities` treats no pack / an unseen id as
  unknown (the owner asked); `result.PRIORITIES`; Offline Test = VESTA_ASKER "page" (a script that writes its own
  records checks and records nothing then).
  0.12.187 (owner, 2026-10-13): `paged` reports a read cut short (`logbook_cut`); the pack keeps every entity's
  device (`entity_devices`, `device_id_of`); a finding about a DEVICE is named by its device, a measurement by its
  asset; reconnect wording reads the device's "uptime" entity; a change needs every confirm day (`rules._held`).
  OPEN, told owner: name-word heuristics (knowledge_pack *_WORDS, energy_period "main"/"phase"/"returned",
  filtration_optimiser "_pump") — owner 2026-10-13: generic words, not villa data; low priority (main meter could
  come from HA's Energy settings one day).
  0.12.188: a drop is a restart's only near Home Assistant's own "started" entry; the 20-entities crowd filter is
  gone — never reintroduce a crowd count. 0.12.510: see `vesta_shared/restart.py` below.
- No PDF (owner, 2026-09-30): the reports are self-contained HTML pages sent
  as attachments. Chromium was ~480 MB of a 1.1 GB image for this alone.
- ⚠️ The Dockerfile's layer order is what an update costs the Yellow: agent
  code LAST, libraries built from `install_files` only (`manifest
  build-inputs`). 0.9.1 re-sent ~840 MB for a few KB of code.

## What the AI can use, and the page's controls (0.12.46)

- `vesta_agent/tool_access.py` is the one answer to "may the AI use this tool": Toolbox builds only its
  `allowed_for` set (by who asks); the page draws its switches from `catalog()`. Only
  a tool HA MCP marks `readOnlyHint` (and not destructive) can be on. For a person, a skill's `tools:` limits and stops
  NOTHING (owner, 2026-10-10: "only the user role shall control what is available, and the skill shall adjust to it"):
  `unavailable` says what a run lacks, to the AI (read_skill) and on the page ("Works without a tool").
  The facility manager's groups are on when policy.yaml leaves them out, but `FM_OFF_BY_DEFAULT` (automations, cameras:
  off unless `tool_access.fm` says true; security audit 2026-12-25, A2-6): `fm_default` / `fm_may` are the one default,
  read by `fm_denied`, the Rules form and what it writes back (`ui.policy_doc`: only what differs from the default) and
  the history's words.
- **`direct` is never accepted for whole kinds of devices** (security audit, 2026-12-25, A2-1): `policy.NO_DIRECT_DOMAINS`
  (lock, cover, alarm_control_panel, switch, script, scene, button), the one list `read_policy` (the rule is a problem
  of the file, `not_direct`, and reads as "any"), `check_service` and the Rules form's chip read
  (tests/test_call_service_shape.py). The siren's own rule (`siren.always_owners`) is apart and stricter.
- **What the AI may do on text it read is decided in code** (security audit, 2026-12-25; tests/test_ai_boundaries.py).
  A job ON SCHEDULE has no asker: `allowed_for_job` gives it only what its skill lists (`tools:`) plus `JOB_BASE` (owner,
  2026-12-25; a report a person asks for keeps the asker's tools). A skill with AI jobs and no `tools:` says so in
  `health`'s line; a message refused for a role the job does not name fails the run's end row (`not_its_readers`). Its `send_message` reaches the
  job's own audience only (`routing.job_audience`: its `to` and `also_to`, carried by `turn.Terms.audience`), at most
  `tools.job_messages()` per run; a request it raises says `actions.NOBODY_ASKED`. A `direct` action runs at once only
  with `own_words` (the person's written or spoken words started the turn: app._converse → `Terms.own_words`) and
  while the conversation has read nothing but `tool_access.NAMES_ITS_DEVICES` and searched no web: answered in one
  place, `routing.Asker.direct_now(outside, searched)` (the person, where they asked, a job's audience and
  `own_words` are one frozen `Asker`, built in `turn.Turns._run` and given to `Toolbox.for_run`). (`Toolbox.outside`,
  kept with the resumed conversation by `turn.Turns._run`: State `convread:<conversation>`, gone with it); else it
  is an ordinary request. A guest has `GUEST_TOOLS` = those look-ups and the web: no log, overview or read_skill, and
  an answer the guest filter cannot read is withheld (`without_hidden(strict=True)`). `OWNER_ONLY` (ha_eval_template:
  free text no filter can hold) is no one else's, a scheduled report's only when it reports to the owner alone.
  `vesta_agent/frame.py` is the one frame for text the villa wrote: every tool that reads (`Tool.reads`, wrapped once
  in `Toolbox.tool_objects`), the status check's text and a non-owner's words (briefing.py), what reached a chat
  (chat_facts.py). `redact.py` also masks a value under `code` / `pin` keys.
- The page holds no token: the agent saves HA MCP's list to `<data>/ha_tools.json`; "Try a command" and "Read the
  list again" go through `vesta_agent/requests_box.py` (files the agent answers). A try is checked like the AI's
  call and never carried out.
- Every page save is a row of `vesta_agent/history.py` (`page_history.sqlite`), undoable only while the file still
  holds what the change wrote. Copying a setup: `ui/setup_copy.py` (never people, chats, devices, keys, records).

## A problem's life: one decision, one mover (architecture review, 2026-10-15, 0.12.213–0.12.215)

- `vesta_shared/problems.py` `wants_open` / `settle` / `settle_all` is the ONE answer to "should this problem's task be
  open": open while its finding (at a task severity) or incident lasts, unless a person closed it since the problem's
  latest return; a task a person reopened closes only on a person's Done; a task with no source waits for a person.
  Event sites (close_finding, close_incident, record_night, the repair) record the facts and call it — never decide.
  Do not reintroduce per-pass sweeps (close_outlived, restore_unseen, a night backfill): each had its own rule.
- `vesta_agent/outcome.py` never moves a fault about a task: a script's ticket actions or `faults_changed` run
  `tickets.repair` at once, which makes each fault what `Problems.card` says. Only a chat's fault (no task) is
  created directly. Run by `app.run_code_job`, that repair runs once the skill's turn is released (`carry_out`
  `later`, `Outcome.finish`; owner 2026-12-18, #333): a press never waits for the VESTA UI saves of the steps before
  it; a task open without a fault at the result is owed its fault (kept in the store, `tickets.OWED`), made closed by
  the next repair if a press closed it meanwhile. A repair reads the record fresh at its start (its decisions: make a
  fault, settle a task, reopen); `Tickets.follow` (a card's fault before its push) never waits for a repair and
  decides nothing a repair decides (a reopen or resolve of a fault already so writes nothing).
- `vesta_agent/kiosk.py` reads the Facility record once per result (`one_read`, opened by `carry_out` and
  `run_code_job`): reads and no-change saves use that copy; a save that changes something writes with its revision
  and the next save reads again (the Kiosk stamps the agent's writes); a 409 re-reads once. One aiohttp session.
  Each read names the record held (`X-VK-Held`, its tag, kept in memory only): a Kiosk that would give the same
  record answers "unchanged" and the one held, with its faults already read, is used; any other answer, or a write,
  replaces it. A Kiosk that knows no tag gives the record at every read (`tests/test_kiosk_held.py`).
  A request slower than `logs.slow_request_s` is one warning; a slower run says its parts (`timings.py`).
- `vesta_agent/usage_log.py` writes one line an hour: the memory each part of the app holds, and what the app wrote to
  disk (2026-12-28). A script's own "took" line says each tool's calls and seconds, and what it saved whole to the store.
- `vesta_agent/standstill.py` measures how late a one-second wake comes: the Agent itself standing still, never a slow
  answer from elsewhere. Standstills that keep coming for `agent.standstill_minutes` are told to the owner once, and
  their end once (retro, 2026-12-23: about 18 s at each check for days, known only to the log).
- `vesta_agent/allowance.py` is how much of the AI one person, one chat and one day may use (security audit
  2026-12-25): the AI answers (`Vesta._may_answer`: every turn a person starts, a Continue included) and a person's own
  approval requests (`Actions.request`) counted per person and per chat over `people.count_window_minutes`
  (`chat.answers_per_person`, `chat.answers_per_chat`, `actions.requests_per_person`, `actions.requests_per_chat`;
  in memory, the owner counted like anyone), and the day's AI cost read from the run records before any run starts
  (`runner.run`, `ai.daily_spend_usd`, `api_errors.DAILY`: answered like no credit). Never an alert, never a request
  no person asked for (`tests/test_allowance.py`). The owner is told once per limit and per window
  (`Pace.owner_due`; the sentence `owner_said`, sent by `tell_owner` through `Outcome.carry_out`, never in the chat
  that just read the refusal): the answers from `Vesta._tell_owner_answers`, the requests left by `Actions.request`
  (it runs in a worker thread) as `Actions.owner_notes` and sent by the tool that asked (`tools.Toolbox`). The day's
  spending is told by `ai_outage` as before.
- What the Agent reads again every few minutes is the skill's `rechecks` (skill.yaml), read by recheck.py itself and
  carried to the Kiosk as each fault's `check`; the Kiosk's card and (i) say what the fault says, never a copy.
- A duration in a fault's title is worded by the Kiosk when shown (`titlePattern` + `since`), only to a Kiosk whose
  /agent/v1/info lists the field, never on a person's title.
- Tests: one pretend villa, `tests/villa_timeline.py` (states, history with the carried-over first row, not found).

## Work in progress: one record of what runs (architecture review round 2, 2026-10-16)

- `vesta_agent/in_progress.py` `InProgress` is what runs, for whom, what it promised and whether its result arrived:
  a scheduled run, a job asked for in a chat, a question being answered, a scheduled report holding its chats
  (`held`). `kept(item)` is the ONE "cut / finally" (a stop keeps the record; an end, a failure included, clears it
  and says it ended); `arrived(origin)` is the one "its result came" (Delivery.send only); `left(kinds)` reads at start
  what a stop cut, once, each with `ON_START`'s decision for its kind (scheduled: run again in its window; a chat's
  job or question: tell the chat; arrived: nothing). The words are `Item.cut_text`. One instance (`Vesta.work`) is
  shared by Delivery, ChatJobs and the Scheduler; state.py keeps the keys (`jobrun:`, `chatjob:`), unchanged — an
  older engine's "|delivered" row reads as arrived. ChatJobs keeps the waiting message and "typing…"; the scheduler's
  task map is task control (never twice, `idle`), not a record. Superseded above: `state.RUNNING_JOB`, `job_running`,
  `jobs_cut`, `chat_job(s_cut)`.

## Rewriting a skill's instructions (retro, 2026-10-15)

Before shipping a rewritten SKILL.md, list every rule of the old version and find each in the new one: the
investigate rewrite (0.12.216) lost "the summary explains the recorded times, never repeats them" and its new example
broke it. A rule a test can check gets one (test_investigate pins the example cause and the example summary). Keep the
step numbers the scripts' messages cite (page.py: "SKILL.md step 6").

## A read of the past says how far it got (architecture review round 2, 2026-10-16)

- `HABase.history_read` / `logbook_read` hand back the rows WITH where the reading stopped, the period's end brought
  back to now (`vesta_shared.past.until`). `past.History` answers "the state at a moment" (`state_at`) and "each
  state's period" (`periods`), never past `reach`; `past.unread(what, when)` is the one sentence for the rest
  ("… could not be read whole: nothing is known after …", /investigate's). Readers: investigate (timeline, its chart,
  its normal, around), investigation_facts (cannot-tell line, a lane's last band), the night check (a pump's runs —
  a run still going at the cut is dropped, `features.ended_runs` — and the logbook note), the reports (a rule's runs,
  the state at noon), `device_state.out_for` (a read short of now is "not yet").
- ⚠️ history() / logbook() keep their plain lists and still set `history_cut` / `logbook_cut`: a starter skill edited
  on the villa is kept by updates and reads them. Do not change their returns. A client of another shape gets the
  reads from HABase over those two attributes (tests' stand-ins subclass HABase; `TimelineVilla(cut=…)` stops a read).

## The villa's electricity from its own Energy settings (architecture review round 2, 2026-10-16)

- `vesta_shared/energy_setup.py` is the Kiosk's Energy window rule (dev2 `src/config/energyModel.ts`) in Python: the
  settings' grid in / out, solar and devices with their nesting (`included_in_stat`); used = grid in + solar − grid
  out; untracked = used − the TOP-LEVEL devices (a device inside another is counted once); `overlap` when the top
  level exceeds used. tests/test_energy_setup.py replays the Kiosk oracle's cases (energy_model.mjs) with its kWh.
- Read with `HABase.energy_prefs` → ha-mcp `ha_manage_energy_prefs` mode "get". ⚠️ The tool writes in every other
  mode (set, add_device, remove_device, add_source; ha-mcp marks it destructive): `ha_client.READ_ACTIONS` is now
  {tool: (argument, read values)} — this tool keys on `mode`, ha_manage_blueprints on `action`; a writing client is
  held to it too.
- roi-energy `energy_period.py` builds on the settings (`basis: settings`, `total_from`) and falls back to the name
  guess (+ input_text.villa_main_meter) only when they give no grid or solar source or cannot be read
  (`basis: names`, `total_basis` in words). The reports' days, trend and "use while empty" read `Ctx.daily_total`
  (the same rule over `total_from`), never one meter by name. Closes the 0.12.187 OPEN note on energy_period's
  "main"/"phase"/"returned" words (they remain, as the fallback only).

## An alert card: one table of steps, a heading as facts, one set of words (architecture review, 2026-10-17)

- **One table of steps** — `vesta_shared/message_format.STEPS`: each step's history words, its title word, whether its
  bottom line says its own time, whether the Kiosk's card tells it. `result.STAGES` is its keys plus `pressed`. It
  replaced five tables (`notice.STAGES`, `HEAD_WORDS`, `TIMED_STAGES`, `NOTED_STAGES`, `result.STAGES`). A new step is
  one line. The alert desk's own `ASKING` (which notice asks for an answer) and its "FM" / "the owner" wording stay in
  the skill: skills before code.
- **A heading is facts** — `layout.head(title, to, history, word)`; `notice.Notices.heading` returns it, `layout.render`
  draws it. Nothing reads a heading back by pattern any more: `retitle` sets `word`. A heading stored as text (a record
  from 0.12.229 or earlier, or a "For: …" one) is read once by `layout.head_of`.
- **One set of words for the villa's own alerts** — the words block of
  `homeassistant/custom_templates/vesta_message.jinja` is written by `villa_files.jinja_words`
  (`python -m vesta_shared.villa_files`), and a test fails when it differs or a word is written by hand outside it.
  Those blocks (and the chats and visit words in the two packages) are only the first-install values: the agent tells
  the villa its live ones (`villa_files.villa_values`, from the villa's alert desk) with the event
  `vesta_agent_values` into `sensor.vesta_agent_values`, read back every 5 minutes (`Vesta.tell_villa_values`), and
  every villa template reads that sensor first (owner, 2026-11-26: no villa file pasted for a changed value).
  Its last line names its recipients when it is sent to more than one role ("(Owner and FM)", owner 2027-01-02), read from
  any of their words separated by ",". Its check sensor reads the older layouts as "ok" too: save the package first. The
  template itself stays: an alert never waits on the agent. Its tests render it in an immutable sandbox, as the
  villa's system does.

## Round two: a chat reply, an incident's notes, one read guard, skills recorded by the release (architecture review, 2026-10-17)

- **What a chat turn's reply is**: `vesta_agent/turn_reply.TurnReply.compose`. Its seven rules, in order: the answer
  and its last-words fallback, a page's message is the answer, the failure in plain words, a report without the AI,
  Continue, offered faults, and silence under an approval request. app._converse runs the turn and sends the `Reply`.
  Tests: `tests/test_turn_reply.py`, one table per rule, no agent.
- **An incident's notes**: `vesta_shared/store.Notes`, `notes_of`, `Store.note(iid, set, drop, **cols)` and
  `Store.take_note(iid, key)`. The single `payload` column holds the alert's claim, the desk's working notes and
  engine→desk mail (`kiosk_reopened`, `unreached`). Every write changes only its own keys, against the record as it
  stands, inside one `BEGIN IMMEDIATE`. Nothing rewrites the whole payload any more: desk.py, problems.py, facts.py
  and investigate.py read through `notes_of`. This fixes a race: `quiet_after_done` wrote back a stale copy after
  reading the villa, so a Kiosk reopen in between lost its note. The stored format is unchanged.
- **One read guard**: `vesta_shared/read_guard.refused(name, args, known)`. It owns READ_ACTIONS, the argument
  rules, the forbidden arguments and the 6-hour villa-wide logbook (LOGBOOK_SLICE is the same constant). Both doors
  ask it: the AI's `tools._proxy` and `ha_client.McpClient.tool`. Which TOOLS a caller may use stays per door. Its
  refusal names no skill script.
- **The release records the shipped starter skills**: `tools/release.py ship` runs `record_shipped` and stages
  `shipped-skills.json` when a staged file is under `starter/skills/`.

## An alert that goes and comes back (architecture review, 2026-10-18, 0.12.239)

The villa's #52 opened, cleared and came back four times in four hours. Decided:
- **A reopening says why, like a close.** The task keeps `reopen_note` beside `close_note`; `Problems.card` returns it
  and `tickets.repair` writes it. A `ticket.reopen` action only tells the engine a fault moved; its words are not read.
- **"N times in 7 days" is the week of the alert's key**, every incident of it (`incident_runs(inc, store)`).
  Whether a return reopens the old number stays the skill's `reopen_hours` (owner, 2026-10-18: after the 4 hours, a
  new number — the same one would be inconsistent).
- **Who closed a fault is read from the Kiosk's step** (`held_tickets["cleared"]`), never inferred from times alone.

## When a device goes offline (architecture review, 2026-10-18, 0.12.241)

Timmerflotte_5969 dropped at 21:46 and stood "Unavailable" in the Cockpit for 4 h 14 min before the night check opened
its fault. Decided (owner: "implement the recommended finding", card 1 of 4):
- **One reading of "offline now"**: `nightly.offline_findings` (per device, an integration down as one) serves the
  02:00 batch and `recheck.py` every 5 minutes. The recheck opens a finding for a device with none open, closes nothing
  it did not see (that stays `back_online`, `back_online_minutes`), and sends the FM the night's own P2 message.
- **`Problems.record` is the night's ledger without its closing**: `record_night` = `record` + close what the night
  did not see. A partial reading (the recheck) records; only the whole night may close.
- **A code job finds the pack through `VESTA_PACK`** (as the store through `VESTA_STORE`): an `every_5_min` job is
  run without `inject`.
- **One problem, one fault (card 3, 0.12.242)**: a device an open alert follows for being offline (its bad states hold
  "unavailable") gets no PM-UNAVAILABLE finding (`vesta_shared.alert_cover.followed`, asked through `endings.holders`); the alert is its record. Needed once
  card 1 made both fire at the same 10 minutes. The villa's own message beside the Agent's card stays, by design.
- **One list of critical devices (card 2, 0.12.243; owner: "the list in the villa's critical devices offline")**:
  `vesta_shared.critical` reads every automation built from the agreement's `criticalDevices.blueprint`, input
  `criticalDevices.input`; the nightly pack keeps it and `KnowledgePack.is_critical` (entity or same device) is the
  ONE predicate — night check, recheck, chat status and reports. The Kiosk's proxy reads the same rule. Nothing is
  critical for what it is (no lock/motor/schedule rule, no family). A failed read keeps the last list.
- Card 4 (one meaning of "offline": "unknown" is not lost) is the Kiosk's (2.496.410); the Agent already had it.

## One owner of "what to do", one opener, the week on a new number, the page's figures (architecture review, 2026-10-19, 0.12.264)

- (Removed 2026-12-18: no "What to do" line, see the last entry.) **"What to do" had ONE owner — the alert desk's route (rules.yaml `check`)**, and every reader got its current
  words: Telegram reads the route live (`desk.details`); the desk CARRIES it on the incident (`store.Notes.CHECK`,
  `desk.carry_check` at an opening, a repeat, a restate, a return and every tick), as it carries the claim; the Kiosk
  fault's note and the digest's "Still open" line read `Problems.check_of`, which reads the SOURCE (an incident's
  carried check, a finding's `detail.check` the night rewrites) and the task's `check_text` only for a record from
  before. `Problems.card` carries it as `todo` (`check` there is the recheck cadence) and `tickets._converge` amends the
  fault's note (`kiosk.todo`) — only a note the agent wrote (`TODO_LABELS`); a person's note stays theirs, as their
  title does. The agreement already lets the agent change a ticket's `note` (a ticket field; the proxy forbids only
  removals and unknown top-level keys), so no contract change.
- **One opener for an alert's task**: `desk._ladder` always goes through `Problems.reopen_task` (open — reopened —
  new), with rules.yaml `raised_words` ("Raised to P2.") when a lowered priority is raised again, and
  `Problems.settle` reopens through the same method. Lowered then raised is one task and one Kiosk fault reopened.
- **A new number within the week says it**: `message_format.STEPS` "new" carries `{times}` and `notice.record` writes
  `run` for it as for "back" ("Alert sent …, 3rd time in 7 days (to: FM)"); the count stays `problems.incident_runs`.
- **The desk's durations** go through `timeutil.lasting` (the agreement's `duration.cases`), never "N min" by hand.
- **The owner's Monday lines** say the weekly page's own figures only (`facts.s_kpis`: alerts, p1, alerts_open,
  open_tasks; `compose.OWNER_FIGURES`); `compose.py owner-weekly` requires `--facts`; a figure an older facts.json
  lacks reads "n/a", never a count of the composer's own.
- Deleted: `outcome_words.clean_summary` (= `messaging.no_code`), `Kiosk.ticket_states` / `update_ticket` /
  `note_ticket` / `tag_ticket` (one-line wrappers over `amend`), `Tickets.resolve` (no caller: a `ticket.resolve` action
  only runs the repair), `tickets.kiosk_reopen_note` (callers use `kiosk_words.reopened`).

## The Telegram layer, measured: one copy per chat, "To:" from the priority, one title word, one writer (architecture review, 2026-10-19, 0.12.265)

Four leads measured with a probe on the real harness (`tests/helpers.make_agent`, the alert desk, the fake Telegram),
then fixed with the probe's scenarios as the tests. Decided:
- **One copy per chat, whatever wrote it.** The villa's own message of a step, taken over in a chat (`ha_messages`:
  its number, heading and buttons — `Outcome.adopt_ha`, `IncidentThread.adopt`), IS the desk's copy there: a desk
  message of the same (incident, chat, step) is not sent to that chat (`Outcome.carry_out`, right after adoption; the
  chat counts as reached for `first_in_line`). `Routing.deliveries` keeps the
  desk's own dedupe (a chat listed for both roles). The rule sits in Outcome, not routing, because what adoption showed
  is known only once Telegram answered and routing's roles (`Notices.audiences`) are what the taken-over copy says. A
  P1 had rung the owner's group twice: the rule's message edited, then deleted for an identical one. "A failed send
  never leaves the chat empty" stays for every chat with no taken-over copy (`IncidentThread._post`: new first, then
  the older goes).
- **"To:" follows the priority, never the chat the rule posts in** (owner, 2026-10-17). Skills before code: the alert
  desk carries whom a priority reaches on the incident (`store.Notes.TO`; `desk.reaches` = people_roles' roles, else
  the priority_does word — "digest", "log"; `desk.carry_to` at an opening, a reopening, a priority change and every
  tick, as `carry_check`). The engine reads it: `Incidents.reaches` → `Notices.whom`, the ONE "To:" of every copy
  of an incident — the roles the priority reaches, widened by every step's roles (an escalation names the owner); a
  priority nobody is sent reads "To: digest" / "To: log", and its step lines "(to: digest)" (`Notices._who`, the
  line's own `reach` record). `Notices.record` writes the roles given and `reach`, never the chat's roles, so no
  later heading reads the chat out of the history; `Notices.went_to` is the one order for a taken-over message's roles
  (this step's, the priority's, this result's, the incident's so far). The chat-role fallback remains ONLY for a message
  about no incident, and — knowingly — for an incident of an older desk that carried no `Notes.TO` (until its next
  tick writes it): a shipped villa may run the older skill.
- **The title word and "To:" are the INCIDENT's — the same in every copy; the Status lines are each chat's own**
  (#55 unchanged; the direction stated to the owner on the review page). `IncidentThread.sync` re-heads EVERY copy: a
  chat the step does not concern (`quiet`, from `Notices.concerns`) keeps its own words and lines and takes only the
  heading through `Notices.retitle`, which is now "the title word (`Notices.word`, closed ↔ existing both ways) and
  the 'To:' (`whom`) as the incident stands now", computed in that one place; `close()` and `_head_now` use the
  same. Measured: Done by the FM, the fault reopened in the Cockpit, the tick's reopen request to the FM — the owner's
  group kept "(closed)" over "Done on … (Wayan)." while the FM's copy read "(existing)". Two older tests pinned the
  opposite ("a step to the FM leaves the group's copy untouched"); they now pin the direction: the group's own Status
  lines untouched, its word and "To:" the incident's.
- **One writer of "<what> on <when> by <who>"** ("(<who>)" before 2027-01-02): `message_format.acted` writes `PRESSED`, the approvals' three notes
  (`approvals.STATES`, each state's tail kept) and the desk's "Noted on … (who): label". A mutation of `acted` goes red
  in the villa's template test, the approvals' pinned notes and the desk's.

## Round two seams: a close by the agreement, a refusal that stops nothing, a reopening told by its skill, one "ran" (architecture review, 2026-10-19, 0.12.265)

- **How a fault was closed is the agreement's rule, read from the file**: `vesta_shared/agreement.py` loads the host's
  `agent-contract.json` once (`/opt/vesta/host/`, else the checkout's `rootfs/opt/vesta/host/` — the tests' copy) and
  `kiosk.status_changes` / `last_close` / `cleared_step` read `ticketUpdate` (notStatusChanges, clearedNotes,
  clearedNotePrefixes) exactly as the Kiosk's fmEngine.lastResolution and the proxy's _fm_last_resolution do: the last
  STATUS CHANGE in time order, an unreadable time first, a kindless close by its note. `fault_of` keeps its interface
  (`cleared` is None when no step closed it; `by` is the close's person on a closed fault). No list of the agreement is
  typed in the engine; tests/test_contract_ticket.py replays all 16 `histories`.
- **`KioskError` says whether the Kiosk refused or was not reached** (`status`, `said`, `refused`): the repair's two
  loops (`tickets._repair` creating, `_converge` amending) log the Kiosk's sentence and go on to the next fault; only
  an unreached Kiosk (status None: connection refused, a timeout) ends the round. tools.py quotes the sentence to the
  chat. The stand-in's `FakeKiosk.refuses(tid, status, sentence)` plays the proxy's no.
- **A person's reopening is a mark the engine sets and a skill clears**: `store.reopen_task(at=…)` keeps the Kiosk's
  own time, `reopen_told_at` NULL = untold (`untold_reopenings`, `reopening_told`; migrated: rows from before are told).
  `Problems.reopened_in_kiosk` marks an alert's told when it mails the desk; a night fault's waits for the
  preventive-maintenance recheck (`reopened_untold`), whose recipient role and title are its settings.yaml
  `reopened_in_kiosk`, the body `kiosk_words.reopened`. The engine sends nothing of its own (no `tell_fm`, no title in
  vesta_agent/); with an older recheck.py the task stays marked.
- **"An automation ran" is one reading**: `vesta_shared.past.automation_run(row) -> Run(at, started_by, is_system)`
  (only a "triggered…" row; `system_run` names a reload or a start from the logbook's shape: `SYSTEM_RELOAD`,
  `SYSTEM_START`). The reports' facts apply the skill's `not_an_alert_when_started_by` to `started_by`; the
  investigation keeps runs only in `automations` and carries a reload or a start as `system_runs` with the skill's
  sentence (investigate settings.yaml `words`) — one line on the answer, one "usual" row on the page.

## Scan 4 seams: one verdict per fact, one sentence per outcome, places named once (architecture review, 2026-10-19, 0.12.266)

- **`tool_access.health` is THE verdict on a skill's tools** — `{ok, problem, line, without, tools, where_tools}`.
  `line` is what the skills list shows under the description and the skill page's "Skill tools" heading says (None
  when every tool is on: nothing to say); `tools` the rows `{tool, label, state, words, on}` (`STATE_WORDS`);
  `where_tools` the sentence behind the tab's (i), in the owner's rule of 2026-10-10 (a tool switched off is gone
  without, the skill runs). The page (`skills.js`) draws them and computes nothing: it counted "N of M not available"
  itself over a missing or never-readable tool, which `without` leaves out, and its own (i) still said a switched-off
  tool made the skill "not working". `setup_copy` judges a tool by `tool_state` (one reading) and says "the villa's
  system"; `test_no_platform_name` reads it too. Tests: test_tool_access (the object), test_page_controls (the page's
  heading equals health's `line` through HTTP; no verdict words in the page's source).
- **A job whose AI sent nothing is its own outcome**: `AiJobs.run` owns "did this job deliver" — a run neither failed
  nor sent (`TurnResult.sent` plus its on_limit steps' `Done.sent` = 0) is recorded as `agent_records.JOB_NO_RESULT`
  `{job, why}`, counted as a failure (`status.figures`), shown on the Costs tab beside the run (`no_result`, no cost),
  and told ONCE with `api_errors.NOT_COME(NO_RESULT)` sent through Outcome as the job's result (so JobNotices deletes
  the waiting message like any result; on schedule it goes to the job's `to`). "Its work stopped with an error" (the
  waiting message edited) remains only for a task that died. job_notices stays pure. The tests' FakeAI must send
  through the run's own tools (`run_["call"]`): a tool built apart does not count as the run's `sent`.
- **"Scheduled jobs run" says what the run did**: `InProgress.kept` — the one cut/finally — writes `jobend:<key>`
  `{outcome: ended | failed | cut, at, why, slot}` for a SCHEDULED item (state.keep_run_end / run_ends); a body that
  knows better than "it raised" says so with `InProgress.verdict(outcome, why)` on the run this task works for
  (AiJobs.run: the model could not run, made without the AI, sent nothing, not set up; app.run_code_job: a script
  that stopped). `status.jobs_run` reads the end row for the claimed slot, RUNNING while the `jobrun:` row stands,
  and the claim alone (`job:`, unchanged: scheduler.py's warning holds) for an older row — `words` ("done", "not
  prepared (why)", "stopped by a restart", "running", "run") is what overview.js draws. Tests: test_in_progress (each
  end), test_scheduler_runner_stop (a cut run reads "cut"), test_page_controls (the Overview row through HTTP).
- **One sentence for "the report you asked for did not come"**: `api_errors.NOT_COME(name, cause, asked, when)` —
  CHAT ("…you asked for could not be prepared: cause. Ask again in a moment."), SCHEDULE ("…It will run again at its
  next time." — only on schedule: a job asked for in a chat read it too), CUT (at `when`, after a restart), NO_RESULT.
  `for_job(name, problem, origin)`, `chat_jobs._carry`, `Item.cut_text`, `start_without_ai`'s failure all call it;
  the noun is "report" wherever a person reads it ("There is no … report that can be started from a chat", not_set).
- **The Overview's figures mean what their labels say**: `status.figures(records, cost)` reads each run as
  `status.costs` does — `agent_records.job_of(who)` (reply or report), `problem` (a failure): "replies written" =
  chat runs without a problem, "reports made" (new) = job runs without one plus a report made without the AI,
  "failures" = FAILURE_KINDS (JOB_NO_RESULT among them) plus runs with a problem. "Per run" and "Busiest day" come from
  `status.costs` (`per_run`, `busiest`); costs.js draws them.
- **One table of causes**: `api_errors.CAUSES = {kind: (cause, what_to_do, owner_fix)}`; `FOR_PERSON[kind]` =
  "I cannot answer right now: {cause}. {what_to_do}", `why_job` = cause, `NEEDS_THE_OWNER` built from `owner_fix`
  (CREDIT, KEY, and DAILY: the day's spending reached, `allowance.py`). The Costs tab's (!) gets `cause` and `what_to_do`, never the first-person sentence (`error_words`
  gone).
- **Every sentence naming a place goes through `places`**: `where(key)` as before, `places.tab(key)` for a whole tab
  ("VESTA Agent page › Skills"); `not_set` points at `where("ai")` (the card "AI brains and limits" — "AI jobs" no
  longer exists); the start_job refusal is `tool_access.start_job_off(who)` — one sentence, "you" to the presser
  (app._press_report), "this person" to the AI (tools.py). tests/test_places_named.py greps the tracked engine for
  "page →" / "page ›" outside places.py.
- **"Already being made" said once, truthfully**: `ChatJobs.start` answers `Started(kind: NEW | JUST_STARTED |
  RUNNING_SINCE, since, by: ASKED | SCHEDULED)` (`chat_jobs.JUST_STARTED_S`; `started_at` gone); `ai_jobs.being_made`
  words it once for both audiences — "scheduled at 19/10/2026 08:00" when a run nobody asked for holds the chat —
  the time through `notice.when`. Superseded: ai_jobs.JUST_STARTED_S, ChatJobs.started_at, the page's WHERE_TOOLS,
  status._error_words, the `needs` field of the skill page (`tools`).

## Round three, the shared leads: one clock, one number, the agreement read, one "{time}", one "offline now" (architecture review, 2026-10-19, 0.12.266)

- **One clock on an investigation**: `timeutil.clock(t, zone, *, days, seconds=False)` — "03:09", "9 Oct, 03:09" when
  the period spans several days, the seconds kept ONLY on the lines the AI reads (investigate.py `at`: a 71-second
  drop, a run of 8 s); the page's log (`investigation_facts._Clock`), its charts (page.py's three label lambdas) and
  SKILL.md's example for the AI's own rows all read it. `timeutil.said(value, zone, weekday=, day=)` is the one reader
  of a stored ISO day or moment on a report page (playbook `_fill`, compose `day()` / `when()`); facts.json keeps ISO.
  `month_label`, `day_label(short=True)` replace the last two strftime calls (test_one_day_format forbids "%d").
- **One number rule**: `vesta_shared.page.number(v, unit=None, *, whole=False)` — compose.num, the charts
  and roi-energy's headline. Decided: one decimal from 10 on (the composer's "12.3"), two under 10 (the
  charts' "0.15"), whole from 100 on and for a tile. A chart tip reads "12.5 kWh" where it read "12".
- **The agreement's words are read from the file, never typed**: `kiosk.KINDS`, `kiosk.AGENT_BY`, `kiosk.taken_step`
  (`ticket.takenStep`: status, kind null, `byNot` the stamp), `problems.agreed(field, word)` (`ticket.origins`,
  `ticket.checks` — an undeclared word is not written). The mapping source → origin word (incident → "alert",
  finding → "night") is the engine's: which word a source means is not in the file. `OLD_TITLE_NOTE` stays a literal
  beside its twin's name (the Kiosk's faultNotes.ts): the agreement has no key, and that file is the Kiosk's to change.
  An unreadable agreement is said once in the log; the engine does not fall back to a typed copy.
- **"{time}" has one filler**: `layout.fill_time(text, now, zone)` (timeutil.moment_label); Poster.post, the thread's
  close and restate, and Outcome.adopt_ha call it. The pending request's words are `approvals.STATES["pending"]`
  (`note("pending", who=, minutes=)`); actions.request reads them. `messaging.SIREN_TITLE` ("Siren") is the one title
  of every message about the siren: outcome reads it; app.py's `_tell_owner_siren` literal "Siren" is to be replaced
  by the constant (the other implementer's file in this round).
- **"Devices offline now" is one reading**: `vesta_shared.offline.devices_offline(pack, states, now, families, *,
  min_minutes=0, alerted=frozenset(), integration_min=None) -> list[Group]` — one walk, grouped by `pack.device_key`,
  named by `device_label` else the asset else the entity, `since` the earliest `last_changed`, `hours` at `now`,
  `critical` by `pack.is_critical`, a device the villa's system knows nothing about dropped once; `merged_integrations`
  is the merge features.py had. Callers: `nightly.offline_findings` (its settings: `unavailable_minutes` as the
  minimum, `integration_down_devices`; its words, `integration_name`; `alerted_offline`), `facts.Ctx.offline` and
  `concierge.status` (no minimum: every one). No threshold in vesta_shared. The kinds watched are ONE list since
  review P (2026-10-27, the owner chose every kind): `offline.watched_kinds()`, the limit `offline.watched_kinds` on
  the Limits tab; the three lists the skills kept (reports.yaml `offline_families`, nightly `WATCHED_FAMILIES`,
  concierge `FAMILIES`) are gone, and a villa's reports.yaml that still names `offline_families` is said in facts.json's
  problems, never read.

## The night check owns each number asked twice (owner, 2026-10-19, 0.12.267)

- **A pump's "Watch" and a battery's "replace / watch" are the night check's.** The weekly page's equipment card is
  "Watch" exactly when the one list (playbook.todo: clues + Problems.open_problems) names its reading; a battery row's
  level is `facts.night_battery_says`: "replace" from an open PM-BATTERY-CRIT / LOW problem (open_problems, so a fault a
  person closed is not shown), "watch" from an open PM-BATTERY-TREND finding read from the store (INFO: never a task,
  never on the list). The page's own thresholds and the power_step / battery_trend clues are gone.
- **`vesta_shared/restart.py`** owns "is the villa's system restarting, was this the restart's" (review, 2026-11-13,
  0.12.510): `minutes()` (the agreement's restartSettle, DEFAULT_MINUTES 5 when it has none — never "off"),
  `settling(client, now)` (its logbook read there; unreadable: not settling, said on stderr), `Restarts` (each restart
  from its "stopped" to settle after its "started") and `RestartDrops`; `Guard(client, now)` judges a check's run on the
  wall clock (never the --as-of day) over its whole span (`Restarts.during`). The night's drops, stamps and the
  investigation use the same minutes. device_state keeps the old names for a villa-edited skill
  (tests/test_shared_names.py lists every name a released starter skill imported). The alert desk's rule_gone is left
  alone: it asks "gone for clear_minutes", already held.
- **A check writes its faults through one Session** (review, 2026-11-14, 0.12.512): `Problems.session(store, client,
  check, now)` (problems.Session, attached as `store.fault_session`) judges the restart at the run's start (`rested`:
  nightly and recheck return at once) and at the first write (`writes()`; every writer of Problems asks it and raises
  `Resting` on a no; after a yes the run finishes). A person's Done on a missing device (forget_dismissed) waits too.
  A rested night returns `result.RUN_AGAIN_AT` (settle time from now) and does not beat; `Scheduler._again` runs the
  same slot once more at that moment, even past its window (in memory only). Writes outside a session (the engine's
  repair, a person's close, tests) are not judged.
- **The fault log follows the cards** (0.12.512): a row per move of a fault's card in a session: opened, reopened,
  closed (Problems.settle), reworded (Problems.reword, record's new words for an open card: note "was …"). A finding
  with no card (below TASK_SEVERITIES) is not logged. outcome.carry_out copies each to the Agent's log (`fault_lines`)
  and the calls table (`fault_written`); a rested run is one line.
- **Which files make up a skill** (0.12.512): `skills.skill_paths(folder, villa=)` (is_junk: dot names, __pycache__,
  *.pyc) is the one list behind seed, the reference copy, _replace (villa=False), skill_files, fingerprint
  (villa=False; a clean folder hashes as before), the editor's trial copy, the Files listing and an import's zip
  entries. `release.py ship` refuses while the starter folder holds untracked or ignored files (but Python's caches).
- **`vesta_shared/battery.py`** owns a battery's charge (`charge`; device_state.battery_charge is a re-export for a
  villa-edited skill), its projection (`projection(points, floor_pct, level)`, the floor the caller's setting) and the
  rule ids the reports read (CRIT, LOW, TREND, REPLACE) — kept out of result.py on purpose (one owner per subject).
- **The level the night judged, dated** (review, 2026-10-23, 0.12.325): `battery.RESTED` holds {entity: {"level",
  "at"}}, written ONLY by `nightly.battery_findings(..., at=)` (the night and the recheck): the level each battery was
  judged with (the higher of its window's best and its reading; None with no reading). `battery.rested(store, eid,
  now, at)` uses it while within `JUDGED_HOURS` (36 h: the night's daily cadence plus one run late), the higher of it
  and the reading now, else the reading now. Before, the window's best was merged and never dated: a night with no
  hourly statistics kept weeks-old 50 % on the page beside the night's 8 % "replace now". The old undated entries are
  never read and are dropped at the next write.
- **Later judged stands; level and title together** (review, 2026-10-23, 0.12.326): `keep_judged` keeps, per
  battery, the record with the later `at` (a replayed past night, `nightly --as-of`, never overwrites a newer one).
  The recheck re-raises a battery fault still at its step whose level moved by a WHOLE point
  (`recheck.battery_restated`, then `Problems.record` → `store.raise_finding`, as the night does) and names its open
  task moved, so the summary every reader shows (Problems.current_title) and the Kiosk's fault (tickets.repair's
  `retitled`) say the level the page shows. Before, the page said 15 % beside "battery at 18%" until the night.
- **A retired setting is named**: a skill file's `retired: {dotted.path: what decides it now}`;
  `skill_settings.retired` gives one sentence per key a villa.<file> still sets. Callers: facts (the report's problems),
  investigate main (`settings_not_used` + stderr). reports.yaml `retired_kinds` does the same for a playbook `when` kind.
- **One "running" for /investigate**: `daily.threshold_from_readings` = `running_threshold` over `hour_rows_of(raw
  readings)` (per hour: max, plain mean of the readings — not time-weighted). investigate keeps only its flat_spread
  check (hi = the highest reading, which the old 99.9th percentile already was below 1 000 readings). The share lives in
  four skill files (preventive-maintenance, roi-energy, reports, investigate), held equal by test_skill_settings.
- **Charts by time are vesta_shared.page's**: timechart, hourchart, strip (colours and words as parameters); a skill
  binds its own (investigate page.py: band_of, LANE_STYLE via lane_colour). No starter script uses a `_` name of
  vesta_shared (AST test). `legend` and `pill` are macros of vesta_shared/templates/page_parts.html — a separate file
  because an `{% include %}` does not share its macros.

## The villa's own alerts: "To:" by the desk's table, one closing wording, no press (owner, 2026-10-19, 0.12.267)

- **"To:" by priority is the alert desk's table, also on the villa side**: `villa_files.priority_to(rules)` reads
  the desk's released rules.yaml (`people_roles`, `priority_does`: `ALERT_DESK_RULES`) as data and `jinja_words` writes
  it into the template (`vm_priority_to`). A blueprint passes `vm_priority` (only when its "Who the message is for"
  follows the agent) and `vm_to` ('' then); the template says the priority's words, else `vm_to`, else the villa-wide
  helper. test_ha_message_layout holds every priority to `desk.reaches`. The villa's own copy of rules.yaml
  (villa.rules.yaml) is NOT read: the template is a released file, copied by hand.
- **One closing wording**: `message_format.closing(tail)` is STAGE_WORDS["closed"] and every desk end; the template fills
  "{time}" with `timeutil.MOMENT_FORMAT`; `stage_words(word, time="")` is the agent's fallback ("Cleared.", never a
  "{time}" shown). A blueprint's all-clear gives `vm_stage: closed` and no status; a duration it knows is its text.
- **The template draws no press**: vm_who, 'help', the button labels and the strftime are gone with the villa's task
  rule (vesta_task_actions), which no enabled rule feeds since 2026-08-25.
- **How the template reaches a villa**: by hand — the Agent has no access to /config (`homeassistant_api: false`).
  Copy `agent-src/homeassistant/custom_templates/vesta_message.jinja` to /config/custom_templates/, run
  `homeassistant.reload_custom_templates`, and only then save blueprints that pass `vm_priority`: with the old
  template a rule following the agent says the villa-wide "To:".

## One rule for a close, actions that carry what is read, one Kiosk door, the Kiosk's window (architecture review, 2026-10-19, 0.12.267)

Owner: "proceed with the recommended implementation", four cards.
- **A person's close holds until the source is read again, still bad** — for an alert and a night fault alike. The
  alert keeps its path (`desk.seen_again` reads the device after `clear_minutes` and reopens the incident;
  settle follows). A finding: every reading RECORDS the fact — `store.finding_seen` (findings `seen_at`,
  `settle_minutes`) through `Problems.record` (the night; the recheck's new findings, `at`=its now) and
  `Problems.seen` (recheck.py's reading of a device whose finding is open — it skipped those) — and
  `Problems.wants_open` decides: `still_there_after_close` (read `settle_minutes` or more after the person's close)
  opens it again, `reopen_note` = `problems.STILL_THERE` ("Still there after the close.", the desk's words). The settle
  time travels on the finding, as the desk carries its check on the incident, so the engine's repair (settle_all)
  decides the same without reading a skill. Skills before code: preventive-maintenance settings.yaml
  `still_there_after_close` {minutes (10, the desk's clear_minutes), tell, title, words}; none in code — missing, it is
  named on stderr and the close holds. The FM is told by `recheck.still_there_untold` (store.untold_findings_reopened:
  a finding's task reopened with STILL_THERE, untold — whoever reopened it: the recheck, the night, the repair).
- **A task's fault action carries nothing to read**: `result.faults_changed()`; `Problems.settle` / `settle_all` →
  task ids, `record` `task_ids` / `record_night` `resolved` → ids, `close_incident` / `close_finding` → `result.moved`
  (a script's `actions`). `result.fault` is a chat's fault only. `outcome.carry_out` still reads ticket{task_id},
  ticket.resolve, ticket.reopen and a bare task id as faults_changed — a starter skill edited on a villa sends them;
  `result.reopened` / `resolved` / `fault(task_id=)` stay for it (test_outcome: no starter skill builds one). The new
  ids are `record`'s `task_ids` and `record_night`'s `resolved`; `tasks` (a new task's dict, with its words),
  `reopen_actions` and `resolve_actions` stay, built from the ids, kept for a skill edited before 0.12.267 (its
  nightly.py / recheck.py unpack them — test_problem_close runs the old lines).
- **The Kiosk-version gate is `Kiosk._gated`**, inside add_ticket, amend, reopen_ticket, resolve_ticket: an unlisted
  kind is written without `kind`, or dropped when it is in `notStatusChanges` (it would read as a status change); an
  unlisted declared field (`ticket.fields`) is not written (a person's value stays). An info listing nothing → the
  agreement's `ticketUpdate.kindsBeforeList` / `ticket.fieldsBeforeList` (new keys; the Kiosk's sets just before it
  listed them, 2.496.356 / 2.496.382). takes/says are gone; `Kiosk.refresh` re-reads the info while it lists no kinds
  (the repair calls it). ⚠️ The agreement file changed on the Agent's side first: the Kiosk gets the identical JSON
  before release.
- **The heartbeat's interval is the Kiosk's**: `kiosk.beat_every(answer, current)` — a third of
  `offline_after_minutes`, floor `BEAT_FLOOR_S` (30), `BEAT_BEFORE_ANSWER_S` (120) until the first answer; a
  `"cadence": "refused: …"` answer is logged once (the beat counted).

## Every open fault read again every 5 minutes (owner, 2026-10-20, 0.12.293)

Owner: "simplify: remove the split, check every 5 min for all the reported issues — keep it as simple as possible, no
useless exceptions"; "I am worried how I will judge what is a daily-check fault versus what is not". Supersedes the day
recheck below (its times, `day_rechecks`, `kiosk: day_check`, `dayChecksAt`, the card's "day" are gone).
- **One reading per rule, every rule**: `recheck.READS` maps every rule of `rules.RULES` but
  PM-UNAVAILABLE (back_online's) to the night's own function over one finding's rows — battery_findings,
  silent_findings, reconnect_findings, hidden_in_rule_findings, and `nightly.asset_findings` / `level_findings`
  (extracted from run(), so the night and the tick share them). `unreadable()` non-empty stops the tick (Overview says
  which). skill.yaml `rechecks: all` → `Skill.rechecks == ["*"]` → `Problems.card` says "minutes" for every finding.
- **Every rule described once: `rules.RULES`** (architecture review 2026-11-10, card 2): state or event, `per_day`,
  `needs_answer`; whole-device stays `result.WHOLE_DEVICE`'s. `STATE_RULES`, `EVENT_RULES` (nightly re-exports them),
  `endings.ASLEEP_SKIPPED` and `NEEDS_ANSWER` derive from it; `nightly.day_seen` marks JUDGED_DAY and the recheck
  keeps a day's verdict by the same `per_day` (`rules.day_judged`), so the two cannot fall out of step (63a062bb).
  READS keeps only how a rule is read again.
- **A rule judged on a finished day is read over the last finished day**, settled `recheck.day_settle_minutes` (15)
  after midnight — never "today so far". Its verdict is cached per finding and day (`pm-dayread:<id>:<day>`), worked
  out again only when that day changes: a pump fault cannot close mid-day, and closes on the first tick after a clean
  day.
- **The reconnect loops' logbook is kept between ticks** (`recheck.loopbook`, cache `pm-loopbook`): the villa's 72-hour
  read was 9 s / 14,838 rows (2026-10-20). Kept: the restarts and every row of an entity that went offline (all a count
  reads); each tick reads [kept end, now) only; a cut read is kept as far as it reached. Same count as a whole read
  (test_recheck_all).
- The agreement dropped "day" and `dayChecksAt` (Kiosk 2.496.452, copied in 0.12.295). `ticket.checks` ==
  `checksBeforeList` (minutes, nightly): every Kiosk reads both, so `Kiosk.checks()` and `_gated`'s check-word gate
  went too (test_contract_ticket pins that every word the card says is in `checksBeforeList`).

## The night's open faults read again in the day (owner, 2026-10-19, 0.12.268) — superseded 0.12.293

Owner: "refresh the open ones every 4 hours during the days … just re-check the identified ones".
- **A partial reading records; the night OR a day recheck of the very findings it read may close them.** Amends
  0.12.241's "only the whole night may close": `Problems.record_rechecked(rechecked, seen, day, at, note=,
  settle_minutes=)`, beside record / record_night, records each finding read as seen (`Problems.seen`) or closes it
  and settles — only among the ids it was given. A reading that does not name what it judged (the 5-minute recheck's
  new offline findings: `record`) still closes nothing. settle() decides every task as before (a person's close, its
  still-there reopening, a person's reopening, AGAIN_DAYS: a day close seen again by the night is "again").
- **Skills before code**: the times are the preventive-maintenance schedule entries marked `kiosk: day_check` (one per
  time, the schedule's idiom — not a copy in settings.yaml, which the scheduler and the cadence would not read); the
  rules are skill.yaml `day_rechecks`; the close's words are nightly.CLEARED / `cleared_note` (one wording, with the
  time). The engine only carries them: `Skill.day_checks_at` → the heartbeat's `dayChecksAt`, `Skill.day_checked`
  (empty without a day_check job) → `Problems.card`.
- **One implementation per rule**: `recheck.DAY_READS` runs the night's `nightly.battery_findings` /
  `nightly.silent_findings` over one finding's rows. Read in the day: PM-BATTERY-CRIT, PM-BATTERY-LOW, PM-SILENT.
  Nightly: PM-POWER-CHANGE, PM-ENERGY-CHANGE, PM-RUNHOURS, PM-LEVEL-HIGH (judged on a finished day: at 12:00 it is half
  there), PM-RECONNECT-LOOP (needs the villa-wide logbook, where the villa system's own restarts are). Not read back is
  not gone: a missing state or a battery with no value closes nothing.
- **"day" only to a Kiosk that shows it**: `Kiosk.checks()` (info `ticket_checks`, else the agreement's
  `ticket.checksBeforeList`) is passed to `Problems.card`, which says "day" only when listed, else "nightly" (true too);
  `Kiosk._gated` writes no check word the Kiosk does not list. A device with an alert's fault ("minutes") and a night
  fault ("day") has two faults; the Kiosk card shows the soonest.

## A run's own cost, and the skills it used (owner, 2026-10-19, 0.12.269)

Owner's screenshot: one chat's Haiku replies of about 48k tokens on the Costs tab at 0.44, 0.50, 0.52 … 0.56 USD,
climbing reply after reply.
- **Measured, not supposed**: `ResultMessage.total_cost_usd` is the CONVERSATION's running total. The bundled CLI
  (2.1.284) writes a "cost-state" entry into a conversation's transcript and, on resume, restores it (`Cae` → the
  cost tracker), so `total_cost_usd` (`Tg()`) carries every earlier reply — across a restart of the agent too, the
  transcript being under CLAUDE_CONFIG_DIR. The CLI's own budget check subtracts it: "spent" = `Tg() −
  costLedger.restoredCostUSD()`, so `max_budget_usd` was always per run. `usage` is this run's (the screenshot's tokens
  go up and down). Arithmetic: a 47.3k-token Haiku reply costs at most ~0.06 USD even all written to the cache; the
  recorded steps (0.50 → 0.52 → 0.54 → 0.55 → 0.56) are each reply's real cost.
- **One rule, in agent_records**: a run record keeps `session` and `session_total_usd` (the SDK's total);
  `session_before(rows, resume, who)` is the latest recorded total of the resumed conversation (`State.runs_of`: by
  session or by chat, newest first) — a Continue pressed by someone else finds it by session; a record before 0.6.260
  (no `session`, its `cost_usd` the CLI's total) is the base the first time an older conversation is resumed;
  `turn_cost(total, before)` = the difference, or the whole total when it is below (the CLI found no cost-state and
  counted afresh). A run cut by a stop records no total: what it spent, if the CLI kept it, lands in the next reply.
- Past rows are left as they are: they carry no conversation id, so which earlier reply each total included is not
  certain (a conversation also resets by itself). Scheduled jobs (never resumed) and each conversation's first reply
  were right; every later reply of a conversation showed the conversation so far.
- **Skills**: `runner.skills_of(terms.skill, collected)` — `Terms.skill` is the skill a run was started for (an AI job's
  declaring skill via `Turns.job(..., skill)`; a command's via `chat_terms(..., skill)`), then each `read_skill` /
  `run_skill_script` `skill` argument the AI passed, in order, once each — recorded as RUN/RUN_CUT `skills`
  (every ending's record is built by `runner.run_record`: answered, cut, a refused key, the day's spending);
  `status.costs` serves `skills` (empty for older rows); `costs.js usedSkills` draws chips, "—" for none.

## A command a reply suggests, as a button (owner, 2026-10-19, 0.12.271)

Owner's screenshot: asked about the pool pump in a private chat, the reply ended "write /investigate followed by your
question about the pool pump history…" — he wanted a button that starts it.
- **Which skill**: the skill says it, skill.yaml `offer: {label, pressed?}` (only with `command:`; investigate has it,
  proposals does not — it needs a number). The engine names no skill.
- **One owner, start to end**: `command_offers.CommandOffers` — `rows` (turn_reply rule 7, buttons added to the
  others) and `press` (button_data.COMMAND `o:<id>`). The question is the PERSON'S (`asked`), kept in State
  `command_offer:` (RECORDS); the data carries only the id (Telegram's 64 bytes).
- **Who may, one rule**: the button IS "/<command> <question>" typed in that chat (`command_offers.typed`, the event
  Home Assistant fires), judged by `app.Vesta.gate` — intake.gate with the villa's rules, the method handle_message
  uses — for the asker at the reply and for the presser at the press. No second copy of "who may run a command skill".
  Today that is anyone the villa knows in a chat it lists, with the skill switched on; a rule added to intake.gate
  reaches the button by itself.
- **The press**: read, judged, claimed once (`State.claim_command_offer`; nothing awaited between the read and the
  claim), said under the message (`Delivery.settle`, shared with FaultOffers; the pressed button goes, the others stay
  from the message's reply_markup), then `handle_message` runs the typed command — so the request, its brain, limit,
  page and fault offer are the typed one's (test: the run's skill, tools, limit, brain and prompt equal typing it).
- **The subject goes with the question** (review, 2026-10-23, 0.12.326): `Toolbox.about` keeps what each read of the
  villa was about ({tool, entities: "Name (entity id)" where the pack names it, else the id; period in words via
  `status.read_subject`}, entity-id shapes only); `TurnResult.about` carries it; `command_offers.subject` keeps the
  reads of the skill's `after_reading` tools beside the question (`command_offer:` `about`), and the press passes it
  to `handle_message(about=)` → `_converse`, which adds "about: …" under the request (only for a command; an event's
  own fields never give it). A command still starts a fresh conversation. An offer no longer on record
  (`State.command_offer_kept`) reads `TOO_OLD`, never "Already started.".
- No button under the same skill's own request, nor without a question (a Continue, a photo with no words).
- Mutations red (tests/test_command_offer.py, test_turn_reply.py, test_page_controls.py): no question allowed; `offer`
  ignored; the same-request skip removed; the gate skipped at the reply, and at the press; the gate loosened to "not
  dropped", or to always; the claim not checked (press) and its used/chat check, its write; the answer kept instead of
  the question; every button removed on the press; the rows replacing the others (turn_reply); the press routed to the
  fault handler; another question run; the skill.yaml checks (no command, unknown key, no label); the page's row.

## Where a device stands, and what a sleeping one reads (architecture review, 2026-10-21, 0.12.312)

Six releases in a row taught "asleep" and "hidden" to each check by hand; some were missed (owner-visible: a sleeping
door sensor's battery never judged; a device hidden with an open offline fault closed at 02:00 as "Cleared" while
still off; an investigation calling a sensor with no value "stopped reporting").
- **One answer to "what does this state say of its device"**: `KnowledgePack.standing(entity_id, state)` →
  device_state ANSWERS / NO_VALUE_NOW / OFFLINE_NOW / ABSENT, or ASLEEP_NOW ("unavailable" from a device the Kiosk
  lists). Read by offline.devices_offline, nightly hidden_in_rule / silent / _device_still_talks, investigate.around.
  Whether the agent watches an entity at all is `KnowledgePack.is_watched` (not hidden — by entity, as the Kiosk hides).
- **One way the villa's states are read by a check**: `asleep.read_states(client, pack, now, ids)` — each sleeping
  device given its last real state (`awake_states`). The night check, recheck_open, the reports' Ctx.states, the
  concierge's status and the alert desk read through it.
- **One way the Kiosk's list arrives**: `KnowledgePack.load` attaches `asleep.listed(path)`; the VESTA_PACK fallback
  inside is_asleep and the tools' second read are gone (tools read the pack once per run; app.pack() reloads when the
  list file changes too).
- recheck.back_online closes by reason: gone (GONE_NOTE), hidden (HIDDEN_NOTE), asleep (ASLEEP_NOTE), back.
- build_pack writes beside and swaps in (os.replace): a pack rebuilt in the day is never read half written.
- investigate: a NO_VALUE period is shown (its band "reported no value") but is never an unusual moment nor an alert.
- Mutations red (tests/test_asleep.py): nightly reading raw states (battery), the hidden close removed, standing
  without ASLEEP, load without the list, the reports' raw states, NO_VALUE back in the alert line.
- Not done: rules.availability_rules still repeats the offline minutes test (its callers pass devices_offline's
  groups; harmless); the three family lists stay as ARCHITECTURE.md left them.

## A sleeping device over a window, and one list of wording rules (architecture review, 2026-10-22, 0.12.319)

- **One rule for a past window**: `asleep.held_window(client, pack, ids, start, end, now)`, the History every reader
  of a window takes for a device the Kiosk lists: sleep rows dropped, the carried-over "unavailable" replaced by the
  last real state before the window (`asleep.last_real_days` back), none known: no state at the start. Read by
  device_state.out_since (pack passed by the alert desk) and investigate.read; `without_sleep` and the inline filter
  are gone (test_asleep deletion test).
- **Nothing real within the days read is an answer**: last_real → `nothing_since` + `last_known` (within the history
  kept); awake_states marks it asleep with the raw state; `unheard` is the one wording, `last_value` the battery's
  value. A cut read (history_read) is left out.
- **One list of wording rules**: tests/wording.py BANNED, one line per rule; test_wording reads the shipped
  person-read texts (SPOKEN files' strings, the page's JS strings and HTML text, skill templates, every skill YAML
  value, SKILL.md descriptions, Limits says/reached); conftest reads every Telegram fake message, button and toast.
  Exemptions by name in test_wording.FOR_THE_AI. test_no_platform_name reads its pattern from the list.
- Mutations red: held_window without the held row, without the sleep drop; out_since without held_window, the desk
  without the pack; investigate without held_window, find without read_states; last_real without nothing_since,
  without last_known, without the cut check; last_value without last_known; facts dropping the row; nightly on raw
  states; desk's unheard words; a " — " in a Telegram message (app.py), "Home Assistant" in desk's close note, a
  "rule" in rules.js and report.html; a pattern removed from the list.

## A voice message reaches Whisper directly (owner, 2026-10-22, 0.12.321)

- **Decision** ("the Agent asks Whisper directly"): Home Assistant's speech-to-text cannot ask Whisper to find the
  language (`/api/stt` refuses "auto": its Wyoming integration takes only the languages Whisper lists), and Whisper
  forced to English TRANSLATED a French voice note. So a voice message may go to the Whisper app itself, over
  Wyoming, at its own hostname (fact 7). This is the ONE exception to "everything through the villa's system":
  optional (`whisper: off`), with the villa's path behind it, and no token involved.
- **Skills before code**: the Wyoming client is villa-concierge's `scripts/voice.py` (`whisper()`, socket only, no
  new dependency): with the language "auto" it sends `transcribe` with no language, `audio-start`, one-second
  `audio-chunk`s, `audio-stop`, and reads events until `transcript` (data inline or after the header, payloads
  skipped). Limits `voice.whisper_connect_s` (3 s, the name looked up and the connection) and
  `voice.whisper_timeout_s` (60 s). `villa.voice.yaml` `whisper:` host:port (default `core-whisper:10300`) or `off`;
  a fixed `language:` keeps the 0.12.320 path exactly (the villa's system, that language, no direct Whisper).
- **The skill answers either** `{"text", "language"?, "via": "whisper", "seconds"}` (no WAV written) or, when
  Whisper is off, unreachable, refused, silent past its limit, empty or not speaking Wyoming, the 0.12.320
  `{"stt": {…, "whisper": "<kind of failure>"}}`. `voice.Voice.transcribe` takes ready words as they are and runs
  `speech_to_text` only for an "stt" spec; it returns `voice.Heard(text, language)`. The language Whisper detected
  (shape-checked by `speech.LANGUAGE`) rides into the prompt as "a voice message, as transcribed (spoken in
  French)" (`app.converse(spoken=)`); instructions.md rule 6 still decides the answer's language.
- **Record and log**: `via` whisper/villa, language asked, `detected`, `used`, `auto_refused`, `whisper` (why not
  direct: an exception's name or "off"); never the words, the audio, an address or the token.
- Standalone containers have no `core-whisper`: the name does not resolve, the villa's path runs.
- Tests: tests/test_voice_whisper.py against `wyoming_fake.FakeWhisper` (its own parser of the framing) and a
  stand-in `/api/stt`. Mutations red: no fallback on a failure, a language sent in "auto", the chunk framing
  (payload length), `whisper: off` ignored.

## How a voice message becomes words: one module, one clock, one record (architecture review, 2026-10-23, 0.12.323)

- **Supersedes the mechanism above** (the decision stands: Whisper directly first, the villa's path behind it). The
  skill script decided direct-or-villa and made the Wyoming call; the engine branched on its answer and retried
  `/api/stt`; each wrote half the record. Four clocks (3 + 60 + 90×2 + 120) reached about 243 s, the script's could be
  set below Whisper's (killed before the fallback), and with Whisper unreachable the villa was asked "auto" (always
  refused here) before the saved language on every message.
- **The skill answers a plan** (villa choices stay in villa-concierge: which Whisper, `whisper: off`, a fixed
  language, the order): `{"wav", "seconds", "attempts": [{"whisper": "host:port"}, {"stt": "stt.x", "language":
  "auto"}, {"stt": "stt.x", "language": "<saved>"}], "down", "otherwise"?}` or `{"error"}`. `otherwise`: what the
  person is told when a transcriber heard nothing; `down`: when every attempt failed or was refused (0.12.326).
- **`transcriber.Transcriber`** runs the attempts in order through `WhisperDirect` (`wyoming.py`: framing, every
  address IPv4 first) and `VillaSpeech` (POST /api/stt, the token), one interface `attempt(step, audio, seconds) ->
  Heard | Missed(kind, why)` (0.12.325), and stops at the first words. A plan's attempt is shape-checked (`step_of`: host:port, `stt.*`,
  LANGUAGE); one it cannot run is recorded with why, never guessed.
- **One clock**: `voice.timeout_s` (120 s, lo 20, hi 600) starts when the audio is fetched: the skill's script gets
  what is left (whole seconds), then each attempt. `voice.whisper_connect_s` only caps the connection wait, never
  beyond what is left. No other voice clock exists (test_transcriber pins the `voice.*` limits).
- **A refusal is remembered while the app runs**: `Transcriber.refused` holds (stt entity, language) the villa
  answered 415/400 to; that attempt is skipped ("refused before"). A restart forgets (one refused request is the
  cost). Any other failure moves on to the next attempt.
- **One record** (kind "voice") and one log line: chat, seconds, took, via, stt, used, detected, auto_refused,
  attempts [{via, stt, language, why}], ok, why. Never the words, the audio, an address or the token.
- **The language Whisper says**: the villa's Whisper (app set to auto) detects the language but its `transcript`
  carries none (measured 2026-10-23). A language it does send is passed on as "spoken in …" (harmless); otherwise
  the AI gets no language claim and instructions.md rule 6 (the language the message is written in) applies.
  `wyoming_fake.FRENCH` behaves like the villa; `FRENCH_SAID` is the other case.
- Tests: `stt_fake.FakeSTT` (the one /api/stt stand-in), `wyoming_fake.FakeWhisper(answer, delay)`,
  `helpers.voice_agent`/`voice_event`/`voice_record`; test_transcriber (order, clock, skip, record), test_voice_*.
- **"The villa's only speech-to-text", found late** (review, 2026-10-23, 0.12.324): the skill no longer reads the
  villa's system. With no `stt:` named, its plan's villa attempts say `"stt": null` and it adds `no_stt: {"none",
  "several"}` (the person's words). `VillaSpeech.only(seconds)` lists the villa's devices (`villa_entity_ids`: the
  app's reader, `all_entity_ids(fresh=True)`) only when such an attempt is reached, once per message, within what is
  left; failed/none/several is that attempt's why. `Transcriber.run` returns `Heard` or `Unheard(say)`: the `no_stt`
  words for none/several, else `otherwise`, else UNHEARD. Before, the script's read failing ended the message before
  Whisper was tried. `wyoming._connect(host, port, deadline, connect_s)`: the lookup and each address get
  min(connect_s, what is left), recomputed (two silent addresses overran the clock).
- **What the person reads follows each attempt's kind** (review, 2026-10-23, 0.12.325): an attempt answers
  `Missed(kind, why)`, kind `NOTHING` (a transcriber answered with no words: `wyoming.NoWords`, /api/stt "success" with
  an empty text), `FAILED`, `REFUSED`, `UNFOUND`. If any attempt is NOTHING the person reads `otherwise` or UNHEARD,
  never the `no_stt` setup words; those only when nothing could have written the message out. The refusal memory and
  `auto_refused` read the kind (the string matching `refused()`/`REFUSED_BEFORE` is gone). The record is unchanged
  in shape; Whisper's empty transcript is now why "no words" (was "WyomingError", like a broken answer).
- **A service down is not an unclear note** (review, 2026-10-23, 0.12.326): `transcriber.unheard_words` — any
  NOTHING: `otherwise` or UNHEARD; else the `no_stt` words for the villa's only one not found (none, several); else
  (every attempt FAILED/REFUSED, a lookup that failed, no WAV) the plan's `down` (villa-concierge voice.DOWN), a
  skill's older `otherwise`, else the engine's DOWN: "write it", never "try again".

## An alert card's own words in each chat's language (owner, 2026-10-23)

- **Never block, always fall back.** `translation.Translations` is the one module. A card goes out (Poster.post) or is
  taken over (Outcome.adopt_ha) in English at once; when one of its body lines has no translation kept for the chat's
  language (its heading's `lang`, Notices.lang), the copy is recorded first and then `later` starts ONE referenced
  background run per (language, missing lines) — a second copy of the same lines waits on it — bounded by
  `alerts.translate_seconds`; the copy is then drawn again under the incident's lock (`IncidentThread.translated`,
  buttons kept). Any failure (AI error, time limit, no credit, a slot dropped, an edit refused) keeps the
  English. Delivery, the chase, the buttons and the Kiosk never wait on it.
- **One translation per sentence pattern.** `translation.mask` turns each body line into a skeleton with numbered
  slots, numbered left to right: a brace, an incident tag, a [CODE], a quoted value, the incident's own device / room
  names (`incident_names`: the knowledge pack's names of `Incidents.entities`, longest first), dates, times, versions,
  ordinals, then numbers with their measurement units ("1310 W", "+2367 %"). A duration's unit is NOT in a slot ("Held
  {1} h {2} min": translated once). Kept per (skeleton, language) in State (`phrase:`, lifetime BOUNDED: kept whatever
  its age, the oldest go past `alerts.translations_kept`). A translation must keep each slot exactly once (`fits`), else
  that line is not kept and the card stays English; the values are filled back as written.
- **Drawn at render time, kept per copy as `tr`** ({lang, body}). `layout.render` draws `tr` only on a copy headed in
  that language (a copy's parts handed to another chat by `sync` carry the first chat's); `IncidentThread.sync` redraws
  each chat's own (`thread.translate` = `Translations.draw`); `layout.changed(body=…)` drops it. A redraw (reminder,
  press, close) never brings the English back: the cache fills it with no AI call.
- **Inside the Chat answers, never a job** (owner, 2026-10-23: "I shall not see a dedicated Job for this, since it
  shall be fully integrated in the existing alert-desk skill, 'inside' the `Chat answers` setting"; 0.12.334–335 ran
  it as the AI job `alert-translation` with the alert desk's settings.skill_ai pair, "Add them" and all). skill.yaml
  `translate: {instructions}` (the run's system prompt — skills before code; the engine adds only the slot contract
  and the JSON answer); no name, no `jobs_default`. A run's terms are `turn.translation_terms`: no tool, the Chat
  answers' brain and limit per reply through `turn.chat_brain` — the one reading `chat_terms` uses too — so it is
  always on for a chat that reads another language. Recorded as `agent_records.TRANSLATION`; the Costs tab counts it
  with the chat replies on its own row, "Chat replies › alert translation" (`status.ALERT_TRANSLATION`; the
  0.12.334–335 `job:alert-translation` runs are read the same, `agent_records.is_translation`), and neither as a reply
  nor a report in its figures. Never in /api/jobs, the AI brains table's skill rows, "Add them", the Limits tab's
  skill pairs or the setup copy's misfits; the Skills page's row says "its text translated by the AI with the Chat
  answers brain and limit". AN OLDER VILLA: an alert desk edited on 0.12.334–335 (kept by updates) still parses — its
  `translate.name`/`description` are read and ignored, and a `jobs_default` beside a translate with no AI job is
  ignored (refused, it would switch the alert desk off); a settings.skill_ai["alert-desk"] that "Add them" wrote is
  never read and LEFT AS WRITTEN, shown nowhere: dropping a pair of a skill with no AI job on save would also drop
  the pair of a skill switched off for a while.
- **What is kept, asked again, forgotten: `phrases.Phrases`** (review, 2026-10-23, 0.12.335). The one owner of the
  rule; `Translations` asks it. KEPT: an answer that keeps every slot once (`fits`) and is not the English given back
  (`refused`: equal ignoring case, spaces and punctuation, for a line with words). A FAILURE RESTS: an echo, a slot
  dropped, an answer that is not the list, the AI's error or time limit — that (skeleton, language) is not asked for
  `alerts.translate_retry_hours` (24) — State `untranslated:`, RECORDS — its line stays English while the card's other
  lines show translated (before, one such line kept the whole card English and was asked at every redraw), said once
  in the log; a later success clears it. Clock: `Phrases.now` (tests move it). FINGERPRINT: kept under
  `phrases.fingerprint(the skill's translate instructions, translation.rules())` (the patterns and the prompt's
  contract); another fingerprint is never read and its rows are deleted the first time the new one is used — so the
  0.12.334 rows (no fingerprint, possibly echoes) go at the first card. FORGET: Rules › AI brains and limits, under
  the Chat answers row, shows what is kept per language (server `_translations`, /api/rules `translations`) and
  "Forget the translations" (one language or all; core.ask) → POST `/api/translations/forget` {lang|null} → `Phrases.forget`
  (translations and failures). The UI process writes State directly: nothing in it needs the villa's system.
- **The alert's own names first** (same review). `incident_names(pack, entities, live)`: the friendly names the villa's
  system gives the event's entities when it arrives (`app.Vesta._alert_names` → `translation.alert_names` through the
  app's reader, in a thread, within `alerts.names_read_seconds` (5); kept in State `entname:`, RECORDS, so a redraw
  after a restart masks the same), then the pack's. `translation._named`: longest first, whole words; a name of two
  words or more in any capitals ("Test Lock" = the pack's "Test lock"); a ONE-word name only with its own capitals
  ("Pool" never takes "the pool"). The events carry no name of their own (the critical_* blueprints send ids).

## A closed alert's watch, and when a sensor really last reported: one owner each (architecture review, 2026-10-26)

- **A closed alert's watch: `vesta_shared/alert_watch.py`.** The desk carries its two settings on every open incident
  (`terms`: reopen_hours, clear_minutes; `Notes.WATCH_TERMS`), and every close goes through `alert_watch.close` (through
  `Problems.close_incident` and `Problems.closed_in_kiosk`): who closed it (`person`: a person's close the desk reads
  again, `check_quiet`), whether it can come back (`can_come_back=False`: the automation gone, the villa back online —
  its next outage is a new number), which writes the length (`Notes.WATCH_MINUTES`: the reopen window, and for a
  person's close the desk can read again at least its wait) or drops it. Every reader asks it: `until` (the Cockpit's
  confirmsBy), `watching` (the "(watch)" title; a watch nobody ended is left after `alerts.late_close_days`, the limit
  the desk's late all-clear reads too — no day typed in the engine), `reopens` (the desk's "Back again" under the same
  number: within the watch, never a second reading of reopen_hours), `over` (the desk's last word, or none when its
  alert came back as another number during a watch an older desk carried), and the desk's closing words say the
  length the close wrote (`minutes`). With reopen_hours 0 an alert the villa clears is watched nowhere. An incident an
  older desk carried only a length for keeps it.
- **An alert's standing: `alert_watch.standing` (architecture review, 2026-11-20).** One answer to "the same problem as
  before?" for every event of an alert: OPEN (its run's open incident for an all-clear, else its alert's under its
  permanent number or its old name), LASTING (closed "Not a problem" and the same occurrence said again, inside its watch
  or after; a day silent and it no longer holds), BACK (closed and watched still), LATE (an all-clear or giving up of a
  run closed within `alerts.late_close_days`), NEW; an all-clear's `ends` is the "Not a problem" it ends (`lasted`).
  **The same occurrence, or the next one: `alert_watch.same_occurrence` (owner, 2027-01-02).** "Not a problem" holds only
  for an automation that says itself when it is over: its event's `all_clear: true`, or `mode` from a blueprint saved
  before that field. Any other alert is a check or an event of its own: a NEW alert, a new number, and the older hold
  ends. Except `sent: false`: it only started again (a restart, a save) and sent nothing. So a pump's daily check
  reports it every day, a restart never. Accepted: VESTA stopped for more than 35min, the villa no longer knows the
  alert is in hand, sends it at the restart, and it takes a new number.
  Reads only: `file` brings the incident found up to date with its alert's names. The module writes every note of an
  alert's life (an open run's clearing: `repeated`, `holds`, `cannot_tell`, `clearing`, `clears_at`; THE close; the
  read-again: `awaiting`, `read_due`, `read_again`; THE reopening: `reopened`, `came_back`, `not_over`, dropping
  `RUN_NOTES` whichever way; the watch's end: `watches_over`), every moment read aware (`_at`, `moment_key`). The desk
  dispatches on the verdict and keeps every word; the Cockpit's reopen goes through `reopened`.
- **A person's close: `vesta_shared/close_kind.py`; where an alert's life stands: `alert_watch.stage` (architecture
  review, 2026-11-26).** Done, No action needed (the Cockpit's) and Not a problem are three `Close` kinds, each saying
  its promise once: `read_again` (read again after the desk's wait, watched as every close) and `holds` (held while
  the problem lasts, or until the next check of an automation with no all-clear: never watched, repeats recorded only, its Automation told to go quiet, its task NOT_A_PROBLEM).
  Telegram's and the VESTA UI's buttons hand over `of_button`, the Cockpit's steps `of_step` (`kiosk.gestures`'
  `close`); an alert the desk CHASES tells its Automation the same from its first message (`vesta_shared/in_hand.py`, once per result and per run: chased, on hold,
  or closed Not a problem; owner, 2026-12-12 — VESTA's reminder and escalation replace the rule's repeats; the villa still sends the
  alert itself, and unheard the rule repeats as before); `alert_watch.close(by=)`, `Problems.close_incident(by=)`, `person_done(kind=)`, `closed_in_kiosk(kind=)`,
  `message_format.done_in` and `kiosk_words.closed` take the kind (before: `lasting=` here, `read_again=` there, a
  `nothing` flag the reply's words never read). `stage` answers OPEN_NOW, CLEARING, AWAITING_READ, HELD, WATCHED or
  OVER; `closes_at` and `watch_decided` are the faults' and the desk's readings of those notes (no reader outside
  opens Notes.CLOSES_AT, WATCH_TERMS or WATCH_MINUTES). The watch's end has no "still there" words: a held close is
  never watched. Tests: `test_close_kinds.py` presses each kind from each place.
- **One look at an alert's devices: `alert_watch.look` (architecture review, 2026-12-11).** The tick's three readings
  (an open alert's claim, the read-again after a person's close, a "Not a problem" still there) were three loops of
  the desk, each deciding what `still_there` True/False/None meant for its stage and which note to write. Now
  `to_read` lists what is read (open, then lasting, then a person's close whose wait is over) and `look` takes the
  reading and the alert's stage and answers the step (HOLDS, ANSWERS, SILENT, SAY_SILENT, WAITS, CLOSES; STILL_THERE,
  CONFIRMED, UNCHECKED; LASTS; NOTHING), writing its notes (clearing, silence, the read-again taken, the hold
  refreshed). `desk.seen_again` is one loop: it reads the devices, says the words, closes (`_close`) or reopens
  (`reopen`). Events of an alert were already one answer (`standing`, `close`, `stage`). Tests: `test_alert_look.py`.
- **What a villa message means for its alert: `alert_watch.hear` (architecture review, 2026-12-13, item 5).** The
  desk's four entrances (intake, resolved, abandoned, restated) each asked `standing`, filed the incident and made
  their own record changes (repeated, came_back, lasted_again, lasted, the ABANDONED note, the restated claim). Now
  `hear(store, ev, now, opens)` answers once, the record already changed: OPEN (a repeat: filed, counted, its latest
  words — `REPEAT_FIELDS`; or a restating: `RESTATE_FIELDS`), BACK (reopened as a new run), LASTING (recorded), NEW,
  HELD_OFF (the desk's maintenance gate, `opens`, asked only for an alert new or back), CLEARS and GIVES_UP (an end of
  its open alert: the desk closes or escalates it), CLEARED_LATE and GAVE_UP_LATE (an end of one closed already: said
  after its close; `lasted`, the "Not a problem" it ended). The desk keeps the words, the sends, the close, the chase
  and its audit lines; `desk.reopen` takes the notes its reopening wrote (`hear`, or `not_over` after a read-again).
  `standing`, `file` and the record changes stay for a villa's edited desk. Tests: `test_alert_hear.py`.
- **Whom an alert reaches: `vesta_shared/alert_routes.py`; who has an offline device: preventive-maintenance
  `endings.holders` (architecture review, 2026-11-27).** `route`, `reaches` and `follow` read the alert desk's routes
  and people_roles once: the desk (`route_for`, `recipients`) and the villa's values (`villa_files.villa_values`:
  `chats`, `priority_to`, `follow`, which replaced `follow_table`) ask them alike, so a villa's own rules give the
  villa's message and VESTA's copy the same priority and "To:" (`test_ha_message_layout`). `endings.Holders` (the open
  alerts following an offline device, the open offline faults) is asked by `nightly.offline_findings(held=)` before
  opening an offline fault, and `endings.read(store=)` reads every hand-over itself (alert, offline, missing); only the
  run's battery steps and the night's fresh missing reading are handed in. `alerted_offline`, `handed_to_alerts`,
  `offline_open` and `missing_hands` moved from nightly.py to endings.py. The critical-devices Automation's wait is read
  from it (architecture review 2026-12-09, item 1: `critical.critical_watch`, each automation with its Grace period and
  what it watches, kept in the pack and re-read on `automation_reloaded`); the night check leaves a device to ITS
  automation for that wait plus `alert_wait_margin_minutes` (`nightly._left_to_alert`, `pack.watchers_of`), and not
  at all while every automation watching it is off.
- **The card one reader sees: `notice.Notices.card`, `redrawn`, `everyone` (architecture review 2026-11-26, item 3).**
  `card(chat, incident, stage, roles, status, …)` is the one first drawing of a copy: its heading (`heading`), its
  bottom line in the chat's language (`bottom`) and the step it was drawn from (`said`), as parts. The agent's own
  message (`posting.Poster.post`), the villa's taken over and a visit's tablet-only card (`Outcome.adopt_ha`;
  `stands=` keeps a close the copy shows word for word) all ask it. `redrawn(chat, incident, parts, head=)` is a copy
  another chat gets (`IncidentThread.sync`): its heading brought up to date and its bottom line in its own language.
  `everyone(incident, parts)` is the tablet's card (was `IncidentThread._for_everyone`): English, everyone's "To:".
  The thread sends and records; it no longer calls `restatus` or `to_line`. `status_story` stays the one list of
  Status lines behind `heading`. Not done, on purpose: the desk's `ha_message` fields stay as they are (they are
  facts but for `alone` and `as_it_stands`, and a starter skill edited on a villa still writes them), and the
  engine keeps checking the shape of a script's answer where it reads it (the script is the villa's to edit).
- **A low battery the villa's own alert follows is the alert's: preventive-maintenance `endings.alerted_battery`
  (owner, 2026-12-01, #221).** `Holders.battery` = the devices whose battery sensor an alert names among its entities
  while the alert still has its problem (`ALERT_HAS_IT`: open, clearing, awaiting its read-again, or held "Not a
  problem") and is not about states (`store.alerted_states`). `nightly.battery_findings` leaves their LOW/CRIT out
  (the night's and the recheck's one reading), so none opens and an open one is "no longer found": the endings'
  "alert" (now about `_alerted`: offline or a battery's replace steps) closes it "Followed by alert #N, which follows
  this battery." (`handed_to_alerts(store, pack, held)`). The trend line stays. Test: `test_recheck_all`.
- **An alert's close is one line of its story: `notice.close_said` (architecture review 2026-11-27, item 3).** A close
  is said up to three times (a closing message sent, the close in its own words, the close once its watch is over);
  the one that says most takes the line, where the close stands (`status_story.standing`). `Notices.record`,
  `close_step` and `note_step` all ask it (before: `_closed_again`, a pop-and-append and an in-place swap, each its own
  test of the line before). A watch's end said twice is now one line. ⚠️ NOT read from the alert's own record, on
  purpose: the store keeps that the current run closed and when, never the close's words (the desk's, in each
  language, said once: skills before code) nor an earlier run's close, and a close reopened before it was told has no
  `closed_at` left. So the words stay in the story, written once. `settle(final=, closed=)` and
  `ha_message(as_it_stands=)` stay: they are the desk's facts about the close, not drawing rules.
- **When a sensor really last reported: `vesta_shared/offline.reported_since`**, beside `held_since`: its
  last_reported when that moved alone (a real report of the same value), else since when it really holds its state,
  one history read for all of them. The silence check (`nightly.silent_findings`, read again by recheck.py every 5
  minutes) and its "the device still talks" both ask it BEFORE judging, so a restart's stamp neither hides a silent
  sensor nor closes its open fault.

## One name for a problem, one list of watched kinds, one table of the agent's numbers (architecture review P, 2026-10-27)

- **A problem's name: `vesta_shared.problems.problem_name(text, again)`** → {headline, detail}. headline: the text's
  first line through `messaging.headline` (no rule code, no leading emoji: the former `outcome_words.ticket_title`),
  with `again_title`'s "(again: …)", at most `problems.title_chars` (`messaging.problem_title_chars`) — cut before the
  count, so naming a name again changes nothing. detail: the other lines. Readers: `Problems.current_title` (the
  Cockpit's fault, the tasks' summaries through `source_title`), `open_problems` (title + detail: the morning message,
  the weekly page's to-do list, the chat's villa status), the desk's task titles, the night check's message items,
  facts' alert rows and fixed list. The eight title lengths (alerts.title_chars, alerts.task_title_chars,
  problems.alert_title_chars, problems.task_title_chars, kiosk.fault_title_chars, reports.title_chars,
  chat.alert_title_chars, chat.problem_title_chars) are the one `problems.title_chars`; a value a villa set for an old
  key is no longer read, and the Limits tab says so with the key that took its job (`limits.RETIRED`). `kiosk.fault_title_chars()` and `result.reopened` read it.
- **The kinds watched for going offline: `vesta_shared.offline.watched_kinds()`** (above, "the devices offline now").
- **The agent's two numbers: `policy.NUMBERS`** (approval_ttl_minutes, siren_auto_off_min: default, lowest, highest),
  read by the check, `LimitsTab._policy_rows` and `form_schema()["numbers"]`, which the Rules tab's inputs take their
  min and max from (rules.js `bounds`). The Rules tab's "min" after the Approve buttons' number stays: the owner's
  wording (2026-10-07).


## The Knowledge tab's choice files, one table (architecture review round 6, 2026-10-30)

- **`vesta_shared.choice_files.CHOICES`**: one row per owner's choice file of the Knowledge tab (kind, module,
  KnowledgePack method): `links` (asset_links.yaml) then `kinds` (asset_kinds.yaml), in the order the pack applies them
  (a linked schedule marks a motor in the kind guess). `ChoiceFile.path(config_dir)` is the one rule for where the file
  is (the agent's config folder, else beside VESTA_POLICY), `chosen` reads it through the module's `parse`, `problems`
  is its check. Iterated by `PageFiles` (TEXT_KINDS: Undo; text_path; check_text), `KnowledgePack.load(path,
  config_dir)` and `Vesta.pack`'s change times; `Settings.choice_path(kind)` for a page's own reads. The modules keep
  only what differs (FILE, parse, problems, text_of; asset_kinds' migration). A new choice file is a module and a row:
  tests/test_choice_files.py drives every row through check, write, Page changes, Undo and the pack.


## How a fault ends, and the siren's request: one place each (architecture review round 13, 2026-11-01)

- **How a fault ends: preventive-maintenance `scripts/endings.py`** (card 2). `ENDS` is every way: missing (followed by
  the device's missing fault), gone (every entity "not found"), hidden, asleep, back online, answers, an alert follows
  it, a battery that moved a step — each with its rules (`about`), its test and its sentence, in that order.
  `read(client, faults, store=, …)` reads the faults' devices once (a failed read reads nothing) and what follows each; `ending(f, reading)` /
  `endings(faults, reading)` answer. Asked by recheck.back_online (every open fault but a missing one),
  recheck.recheck_open (what a rule's own reading no longer finds: its battery step) and the night
  (`Problems.record_night(ended=)` for what closes tonight); `Problems.record_rechecked(ended=)` likewise. Only what no
  ending explains says `cleared_note` ("no longer sees it"). The sentences (GONE_NOTE, HIDDEN_NOTE, ANSWERS_NOTE,
  ASLEEP_NOTE, BACK_ONLINE_NOTE, BACK_NOTE, CLEARED) are written there once; recheck and nightly name them. The old
  `handed_over` / `handed` arguments stay for a skill edited before 0.12.430. tests/test_fault_endings.py runs one table
  through recheck.py and nightly.py and asserts the same note.
- **The siren's request: `vesta_agent/siren.py`** (card 5). `Request.gate` carries a script's `siren_gate` out — not
  asked with someone home, asked (never executed) of the owner while the villa is empty (`WHILE_EMPTY`), a reply to the
  visit's card with its cameras snapped into the visit's sheet and "look" said only when every chat has the card, and
  when it cannot be asked (no siren chosen, or the
  request reached nobody) the warning to every chat of the gate's `to` (the skill's people: the owner AND the facility
  manager, each chat once). `withdrawn_now` is the withdrawal at the press (actions.decide) and at every pass
  (approvals.expire); `always_owners` is policy.owners_alone; `Siren` keeps the automatic stop. Outcome.carry_out only
  hands it the gate. tests/test_siren_request.py proves each guarantee on the module with stand-ins.

## The tablet's card, a Cockpit press, the night check's time: one owner each (architecture review round 14, 2026-11-02)

- **The tablet's card of an incident or a request: `IncidentThread.tell`, kept in `state.incident_card`** (card 2).
  It was held in memory (`_told`): after a restart a request only the tablet holds kept its Approve once decided or
  expired (`_tell_alone` had nothing), and every open alert's card was guessed back from the chats' copies
  (`tell_open`). Now `taken`, `_tell_alone` and `tell_open` read the kept card (no picture: the Kiosk keeps the one a
  later copy does not carry, `vestaMessage.keptOnRewrite`); only an alert told before 0.6.420 is drawn once from its
  newest copy. `inccard:` and `incruns:` (never pruned before) are RECORDS, kept while their alert is open. A note's
  record is built by `kiosk_messages.note` alone (Poster.post's pages and laid-out note, Poster.rewrite).
- **A person's press on a Kiosk fault: `kiosk.gestures`, taken in by `Tickets._take_in` / `_press`** (card 3). Each
  press (close, reopen, take, help) once, in order, after the last one read (`tickets.PRESSES` in the skills' store:
  [at, how many of that moment]); a fault never read here, after its task last closed or reopened. The semantic guards
  stay (a close older than the task's reopening, a reopening older than its close). The card no longer carries the
  latest of each kind (`reopened_*`, `taken_*`, `help_*`, `closed_mine`, `lasting`).
- **The night check's time: `skills.kiosk_jobs`, handed to the skill's scripts as `VESTA_KIOSK_JOBS`** (card 4).
  `nightly.night_clock` reads it; `app.nightly_at` reads the same function. The alert desk's `clear_minutes` stays read
  from its rules.yaml by the night check (round 11, card 1: defined once).
- Card 1 (the night check's messages told by the engine as an alert's are) waits for the owner: one message per night,
  edited in place, is the owner's decision of 2026-10-20 and 2026-10-27.

## What the Kiosk did not take, what the AI is told, one clock, the taken step: one owner each (architecture review round 16, 2026-11-03)

- **What the Kiosk did not take: `vesta_agent/kiosk_owed.py`** (lead 3). `KioskOwed` owes the newest copy per key, of
  two kinds — an alert card or note for the tablet (`kiosk_messages.KioskMessages`, which no longer holds `_owed`) and a
  conversation turn (`tablet.Tablet._write`, written once before: a Kiosk restarting lost the answer). Kept in the state
  (`kowed:`, RECORDS, at most `kiosk_owed.REMEMBERED`); `retry()` at housekeeping, every kiosk.message_retry_s and at the
  first pass after a start, hands each copy back to its kind's writer. A tablet turn's last record is `tabletturn:`
  (RECORDS, at most `tablet.REMEMBERED`): an edit after a restart keeps its pictures and page. One write per turn key at
  a time (its lock), the retry writing the copy owed NOW, never an older one it read. A turn not taken returns its id
  (it is owed). The dots and the words heard stay a courtesy, written once. Not done: one writer for both kinds (per-key
  ordering, skip-identical, pages): the messages push in the background, the turns are awaited.
- **What the AI is told before an answer: `vesta_agent/briefing.py`** (lead 6). `Briefing.before(ask)` → `Told(prompt,
  at)`: the skills' `before_answer` checks (`status`), the chat's facts, the question words; `check_for(person)` starts the
  check beside a spoken question's transcription. A guest is never told the status, and it is not run for one (it was run,
  then dropped in app). What a guest's tools may read stays `tools.Toolbox._reads` (profiles.Reads.for_role). app keeps
  the lock, the AI turn and the delivery.
- **Every N seconds, at once on the first round: `vesta_agent/cadence.Every`** (lead 4). The Kiosk's faults read
  started at 0.0 against a clock that starts at the machine's boot (a power cut: the first read waited 5 minutes); the
  villa's lists had been fixed alone (0.6.422). housekeeping declares both (`kiosk_faults_every`, `recipients_every`),
  and KioskOwed its retry. The wake's coalescing read (`_records`) and the devices' settle (`_devices_due`) are no
  "every N" and stay as they are.
- **The taken step: `IncidentThread.restate`** (lead 7) records its own TAKEN step after drawing the copies, as `_finish`
  records CLEARED (app's `_alert_taken` glue gone; a `kiosk_words.Words` note brings its languages). `Incidents` is built
  once in app and handed to ChatFacts, Notices, AlertButtons (`incidents=`), Outcome and the missed-press line.

## Who is who: the VESTA Kiosk's lists only (owner, 2026-11-03, 0.12.439)

The owner, on the Agent's People table: "isn't [it] redundant, since we are already defining the same in KIOSK
settings? ... shouldn't the VESTA agent config be mapped to whatever KIOSK config is defining?", and chose "Yes, Kiosk
only". 0.12.436 sent to the villa's lists (`input_text.vesta_owner_targets` / `vesta_fm_targets`, set in the Kiosk's
Settings › Messages › Who gets the messages) and kept the rights in policy.yaml's `people:`, with a fallback to People
where a list named no chat (and, round 15, for approvals): two lists of the same people.

- **One source: `vesta_shared/villa_recipients.py`.** `read(ha)` → `{role: [{"chat", "name"}]}`, the name the notify
  entity's friendly_name (the registry's name is null on a real villa), else its id's object part. `get`/`normal` still
  read the older kept shape `{role: [ids]}` (named "<role> chat" until the next reading rewrites it). `WHERE` is the
  Kiosk's place, in every text that sends someone there.
- **`Policy(raw, villa)`** (round 17: `roster.Roster`, handed to Policy): `entries` (one per chat and role), `people`, `destinations` come from the lists only
  (`policy.listed_entries`); being in a role's list gives its messages AND its rights (approving, writing, a group's
  members acting with its role). Phones are not entries. `chats_for` is the lists'; `people_chats` and the "villa list
  else People" fallback are gone (one mechanism), with `legacy_chats`/`legacy_rows`.
- **Never read** (no file: a first start before the villa answered): nobody is listed. The agent logs it at start; a
  role's message is `unrouted` (logged); an approval request is refused with its reason, or waits on the tablet
  (`actions.Actions.request`). The villa's own alerts never depend on the agent.
- **Each chat's language is the Kiosk's** (since 0.12.442; owner, 2026-11-03: "isn't it also redundant to show … the
  language selection?"): set beside the chat in the Kiosk, told as `chatLanguages` {notify entity: code}
  (vesta_shared.kiosk_told) and read by `roster.chat_languages` through the entity each list row was read from; a row
  with no entity, or one the Kiosk names no language for, is English. policy.yaml holds no one: its `people:`,
  `chats:` and `languages:` are retired (`policy_doc.KIOSK_MOVED`). In-chat "answer me in French" was never stored
  (the instructions' rule 6 answers in the message's own language).
- **The page**: the People card shows the lists read only, as Knowledge's "Asleep between reports" shows the Kiosk's
  list (`server._people`, one row per chat, its roles as a chip, its language's name): no control, no chat id.
  `page_policy` reads the lists as the agent does.
- **The knowledge pack holds no chats** (architecture review 20, card 7): its `chats` table (`build_pack --chats`,
  written by `app._build_pack` from the roster's entries) was read by nothing and is gone; `people` is the villa's
  person entities only. Who is who is the roster's alone.

## Who is who in one module, the lists agreed in writing, no "registered", the pack's chats (architecture review round 17, 2026-11-03, 0.12.441)

- **Who is who: `vesta_agent/roster.py`** (lead 1). `Roster(lists, languages)` holds the VESTA Kiosk's lists and each
  chat's language and answers every who-is-who question (person, member, may_approve_in, knows_chat, chats_for,
  delivered_roles, language_of, languages_for, roles_in, group_role, name_in, names_of, chat_label); `Person`, the
  tablet's people (`tablet_*`), `listed_entries`, `role_can_approve` and `NOT_LISTED` live there. `Roster.kept(pack)`
  is the lists as last read, with `read_yet` — the one answer to "read yet?" (app's start log, the People card).
  `Roster.of(owner=[(chat, name)], fm=[…], languages={…})` writes one out (the tests' villas: `make_agent(…, roster=)`,
  `helpers.keep_roster`). **`Policy(raw, roster=None)` holds policy.yaml's rules**, and no one: each chat's language
  is the Kiosk's, read by `Roster.kept` with the lists (`chat_languages`, since 0.12.442). Callers that need who is
  who ask `policy.roster.…` (config.Settings.policy and ui.changes.page_policy build it with `Roster.kept`); callers
  that need rules only (policy_doc, setup_copy, limits_tab, the alert desk's siren time) build none, and
  `policy.roster` raises `LookupError` there — never a silent "nobody" (tests/test_roster.py). A file's retired
  `people:`, `chats:` and `languages:` are dropped at the next page save (`policy_doc.KIOSK_MOVED`).
  A member of a listed group with no entry of their own is named with the group and "not listed"
  (`roster.unlisted_name`: "Anna (Staff, not listed)"), wherever a name is shown: Telegram's first name is the
  person's own choice (security audit 2026-12-25).
- **The lists agreed in writing** (lead 2): agent-contract.json `recipients` (the Kiosk's file, copied):
  `villa_recipients.HELPERS`, `SEPARATOR`, `DOMAIN`, `MAX_CHARS`, `WHERE` are read from it, and `entities()` follows its
  rule (a bare "notify." names nobody). A test drives `entities()` over every agreement example; another holds the
  package's helpers' `max` to `maxChars`.
- **No "registered"** (lead 3): a sender the lists do not name reads `NOT_LISTED` ("This chat is not on the villa's
  lists. Ask the owner to add it in" + WHERE), no Telegram id — the Kiosk picks a chat by its name. Setup copy's
  "stays" names each chat's language.
- **The knowledge pack's chats were their own table** (lead 6): `people` is the villa's person entities only. The
  name merge (lower-cased) is gone: a chat named like a person took that person's role. PACK_RULES 6. The `chats`
  table itself was retired in architecture review 20 (card 7): nothing read it.

## One press, one close, one line per moment (architecture review 21, 2026-11-05, 0.12.453)

- **A button that closes says so in skill.yaml** (`buttons[].closes`, card 3): notice.note_press keeps no line of a
  closing press (its close says it). test_alert_desk checks `closes` is true exactly when the desk's reply closes.
- **The press's receipt is interim** (card 1): alert_buttons settles every copy at once with `interim`; the skill's
  settle that follows replaces it in every copy (IncidentThread.close), so every chat ends with the same last line,
  its watch included. A copy settled for good only takes the new heading, as before.
- **A close is told once** (#118): Notices.record keeps no second closing step right after one; a closing step
  standing is the card's bottom line, never also a line above it (history_lines); at the watch's end the close's own
  words take its closing step's place (note_step). A villa message about an alert closed already (its late
  all-clear, its giving up, a lasting repeat) is `closed_already.py`'s since 2026-12-13 (below).
- **Where a button was pressed is kept** (card 2): note_press records `place`; the Kiosk card's story says "on the
  tablet" (message_format.ON_PLACE, the one place word).
- Not done: the Cockpit's close still says no watch (its watch words are the desk's, words.yaml; the Cockpit close is
  the engine's), and card 4, one "kind of close" owning Done / Not a problem, waits for a third kind (done
  2026-11-26, `close_kind`: the third is the Cockpit's No action needed).

## What a result recorded, every hand-over, endings by standing, the tablet's language, a close's own line (architecture review 22, 2026-11-05, 0.12.455)

- **What a result recorded: `Notices.record`'s return** (card 1). Outcome counted a result's steps by its own rule
  (every notice but a press) while `record` skipped a second close; the villa's late all-clear after a watch counted 1,
  recorded 0, and `before=1` cut the press line from the tablet's story. `carry_out` sums what `record` returns.
- **Every hand-over of a tick reaches the night's message** (card 2): `recheck_open` returns `handed` {id: note}
  (`Problems.record_rechecked` returns `notes`, as `record_night`), and `main` merges it with back_online's.
- **Endings by how the device stands, not by rule** (cards 3, 7): `_device` (every rule but missing and hidden-in-rule)
  for missing, gone and hidden; ASLEEP_SKIPPED for asleep; NEEDS_ANSWER (PM-SILENT) for `offline`, a hand-over to the
  device's open offline fault (`offline_hands`), and PM-SILENT is not judged while offline (`readable`). A hidden-device
  fault's subject is its hidden devices (`entities_of`, the one copy), its automation is read too (`_read_ids`):
  `rule_gone`, `answers_again`. `recheck_open` reads what it no longer finds with the client and the pack, as the night.
- **A fault's words between two nights: `battery.reworded` for every READS rule** (card 5), its `since_words` masked;
  `recheck._restate` is the one writer (recheck_open's restated, gone_offline's offline faults); gone_missing's own
  rewrite names its task moved.
- **The tablet's card in English: `IncidentThread._for_everyone`** (card 4), applied in `tell`: the Status redrawn for no
  chat (`Notices.restatus(0, …)`), the heading's `lang` dropped (the body as written, its translation in `languages`).
- **A close keeps its own step: `notice.close_step`** (card 6), from `IncidentThread.close` when the incident is closed
  (`Notices.closed_now`; PlainWords never): the close's words and languages; a "Closing note sent" step standing takes
  them, a worded one or the watch's end stays. The Cockpit's close still has no watch (round 21's Not done).

## A person's close told by its desk, one line per press, a close kept as made (architecture review 23, 2026-11-05, 0.12.456)

- **The Cockpit's close goes through the desk** (cards 1, 2; round 21's Not done). It was written by the engine
  (`Tickets._press` → `settle_alert`), which knew neither the watch nor "Not a problem" on a person's ticket. Now
  `Problems.person_done(IN_COCKPIT)` closes the incident as before (state is the engine's, at once) and leaves mail,
  Notes.KIOSK_CLOSED; the desk's tick tells it (`cockpit_closes`) through `closed_said`, which a Telegram Done uses too
  (watched unless the desk reads it again first). The engine starts the desk at once (`repair()["handed"]` →
  `Scheduler.frequent_now`). The desk carries its terms from the open, so a close before its first tick has a watch.
  A close and a reopening in one read are told in that order at the next tick; the close then keeps no step of its own
  (IncidentThread.close records one only while closed).
- **One line per press: skill.yaml `tells`** (card 4). A button whose answer says the press (Need help) is still kept
  (the Kiosk card's story names who pressed), and `history_lines` leaves its line to the answer while only the
  escalation it made follows it.
- **A person's close kept on its task** (cards 6, 7): `close_task(at=)` writes `done_at` and `last_closed_at` at the
  Kiosk's moment, `closed_in_kiosk` keeps the words and who; `Problems.close_said` is the one writer of "Done in the
  Cockpit on … by JM" for the still-there message (`{close}`) and the night message's "done" step
  (`nightly.told_closes`: the message's story is the record, a close before the message or after a settled step is
  not news). The night fault's "VESTA confirms by" now counts from the person's close too (done_at).

## The villa's day for every count, a close in every language, a close told late (architecture review 24, 2026-11-05, 0.12.457)

- **The reconnect window ends on the villa's day** (`features.last_day`): `flips_per_day` files each drop under a day
  counted back from the window's end in the villa's zone, and `flap_rules` now sums up to that same day. The 5-minute
  recheck passed `now.date()` (UTC): past the villa's midnight and before UTC's, the newest day fell outside the window
  and a real loop closed minutes after the night check opened it. `reconnect_findings` takes no `today` any more.
- **A person's close in every language, wherever it was made** (`status_words.closed_where`, each language's
  `places`): the night message's "done" step said a Telegram or tablet close in English in every chat.
- **"No action needed" is not a Done** (`kiosk.gestures` `nothing`: a person's cleared step, the agreement's
  `cleared_step`): `kiosk_words.closed(nothing=)` says "No action needed in the Cockpit" in every language, as the
  Kiosk's card does (faultConfirm.closedTold); its watch and read-again stay a Done's. The test Kiosk's `cockpit=True`
  close had kept the cleared step after the Kiosk's Done became work done, so the tests agreed with the engine.
- **A close told after its reopening keeps its line** (`result.settle(closed=True)`, the desk's `cockpit_closes`):
  `IncidentThread.close` records `close_step` for a close that happened even when the incident is open again by the
  time it is told (Done and Reopen read together). Not done: the owner's group, which a Cockpit reopening does not
  reach, keeps its own last line ("Done in the Cockpit …") under the incident's word "(existing)" with that word's icon;
  changing what a copy no step went to shows is the owner's call (each chat its own steps, 2026-10-18).


## A close answered only by what came after it, one moment format (architecture review 25, 2026-11-05, 0.12.458)

- **A finding is seen when its reading shows it** (`rules.Finding.seen_at`). `Problems.record` / `record_rechecked`
  stamped every finding seen at the read's own time, and `wants_open` reopens a person's close once a finding is seen
  `settle_minutes` after it. A reading that looks back did not fit: a reconnect loop counts the drops of 3 days, so a
  loop fixed and closed was "Fault still there after the close" at the next 5-minute check and at every check for 3
  days; a day rule judges a finished day, so a pump fixed at 15:00 was "still there" the next night by the very day it
  was fixed on. Now the reader that knows its evidence stamps it: `nightly.reconnect_findings` the latest drop
  (`features.drop_times`, from which `flips_per_day` counts), `nightly.day_seen` the judged day's start for every
  `asset_findings` / `level_findings` rule (night and recheck alike). A state read now (offline, battery, silent,
  missing, hidden) keeps "" (the read's time). The recheck's per-day cache keeps the moment (`at`); one kept without it
  is read again.
- **A day rule's watch ends with the first whole day after the close** (`problems.JUDGED_DAY`, set by `day_seen`):
  `confirms_by` counts from the start of the villa's day after next (`_day_after_next`, the agent's TZ), so the
  Cockpit's "VESTA confirms by" names the night whose verdict answers the close (a close between the villa's midnight
  and the night run included: the day after next is still the first whole day after it).
- **One moment format in the 5-minute check's titles** (`moment_label`): "devices offline / missing / batteries on
  05/11/2026 09:13.", as every Status line and the agreement's `moment`, never "5 Nov, 09:13".
- Time zones audited (every `.date()`, `date.today()`, naive `datetime.now()` / `fromtimestamp` in shipped code): all
  convert to the villa's zone first, or are log lines in the container's TZ (the Supervisor sets it to the villa's).
- Mutations red (tests/test_close_answered_after.py, test_back_online, test_missing_devices): `record` ignoring
  `seen_at`, `record_rechecked` ignoring the moments, the recheck dropping `at`, the loop's stamp, `day_seen` left out
  of `asset_findings`, the JUDGED_DAY flag and its watch, the two titles. Not pinned: the "batteries on" title (no
  test sends it).
- Dropped: the night message's words around its Status ("New", "Happened again", its title) stay English in a French chat
  while its Status is French; the first copy is all English. Making every copy follow its chat needs a skill message's
  `text_in` on its first post and the tablet kept in English (the review-22 card-4 trap): the owner's call, not done. The owner
  declined it (2026-11-05): rules/decided.md "The night message's language stays as it is".


## Open Ticket on Telegram, said where it was pressed (architecture review 28, 2026-11-06, 0.12.462)

- **The path** (0.12.461, owner 2026-11-05): the alert desk's skill.yaml `buttons` are done, not_a_problem,
  open_ticket, need_help, the tablet's order. open_ticket is `takes: true` (desk.py reply hands `result.take_on` to the
  engine and says nothing itself) and `until: taken` (`AlertButtons.offered` leaves it, and not_a_problem, off a copy
  once the alert is taken on). `Tickets.take_on` writes the agreement's `ticket.takenStep` on the alert's open fault
  by the person who pressed (`Kiosk.take_ticket`: their name as the step's `by` and `who`, which the proxy keeps), then
  runs the repair, which reads it back as any take-on (`kiosk.gestures` TAKE → `Tickets._press` →
  `Problems.taken_in_kiosk`): the chase stops and every copy is restated. One mechanism: the Telegram press only writes
  what the Kiosk's button writes. A Kiosk that cannot be reached, or an alert with no open fault yet, is answered
  plainly with the buttons back.
- **Said where it was pressed** (`message_format.TAKEN_IN`, each language's `places.taken`, `status_words.closed_where`
  as for a close; `kiosk_words.taken(where=)`): read back as the Kiosk's own take-on, a Telegram press was told "Ticket
  opened in the Cockpit on … by Wayan" in every chat. `Tickets.take_on` marks its fault (`_taken_on_telegram`) before
  writing the step, since a repair already running may read it first, and `_press` says "Ticket opened on Telegram".
  The Kiosk's record keeps no place: the mark lives for the repair that reads the step.
- Mutations red (tests/test_open_ticket_telegram.py): the place ignored, the mark left out, TAKEN_IN not among
  closed_where's tables, one language's words removed.


## One visit, one story: the Agent's side (owner, 2026-11-06, 0.12.464, phase B1)

The villa's presence automation will group every presence signal of one visit itself (its record, `visit` in
`vesta_critical_event`: phase `opened` for the first step, `step` for each later one, `resolved` once). Until the
villa sends `step` (phase C), nothing live changes: an event without `visit` takes the old path. Live since
2026-11-07 11:04 (the presence guard's Alert mode removed): its old path's pieces went with it in 0.12.477 — the desk's
`siren_gate` and `signal_name` (open intrusion incidents counted), the siren on a presence alert's repeat, return or
first alert outside a visit, the presence route's cooldown, the "Camera snapshot" messages before a request
(`siren.Request._pictures`); the repeat, the "Back again" reopening and the watch stay for every other route.

| Job | One owner |
|---|---|
| A visit's ONE alert, its story lines, its reminder words, its siren gate (distinct step sources, once per visit), its close (no watch; "Expected: … came home at …") | `desk.py` visit_intake, visit_lines, visit_siren, visit_reminder, resolved |
| A story line, the same key folded into its line wherever it stands (the one fold: `_merged`); a copy's bottom line leaves only notices out (`_cut`) | `notice.Notices.observe` |
| A quiet step: every copy's heading drawn again, buttons and bottom line kept | `IncidentThread.reheaded` (refold shares it) |
| The villa's cards taken over from the record (`visit.messages`), never a card the thread holds or replaced; the generic fix for every run's messages (`replaced`) | `Outcome.adopt_ha`, `IncidentThread.held` |
| The photo sheet (Pillow), sent with a card that rings, put in place elsewhere (editMessageMedia; a text card sent again as a photo) | `sheet.build`, `visit.Visits.sheet/picture` (the one builder, made once per what it is made of), `IncidentThread.picture` |
| A step's burst of photos (the Presence Guard's "Burst, best picked", owner 2026-11-15): one frame kept (the villa's model, `photo_pick` words of the alert desk's skill.yaml, else change detection; cost recorded as `agent_records.PHOTO_PICK`), the others deleted under /media (the app's media map is writable for this only) and the villa told (`dropped_photos`); waited `visit.photo_pick_wait_s` at most, a late choice put in place after (picture + retell); a burst where nothing moved: its camera looked at once more `visit.photo_look_again_s` after the step (a step younger than `visit.photo_look_again_within_s`), kept over its last frame only when it differs from the first (owner, 2026-11-20, #204) | `visit.Visits.kept/_choose/_late`, `photo_pick.Picker` |
| A step's photo stored once with its camera's red mark (owner, 2026-12-13: "redundant if same detection pictures can be saved 2 times"): the Kiosk keeps one picture per red mark of a camera's bar under /media/vesta/cameras/<camera>/<moment>.jpg (agent-contract.json `cameraMarks`); each final photo a visit keeps (a burst's once chosen) is put in place of its camera's picture within `matchSeconds` of its moment, a hard link under the same name: one file, purged once by the villa's retention. Nothing else is written there; with the Agent stopped both stay until the retention | `visit.camera_mark`, `visit.Visits._mark` |
| The villa told (owner, ack, cards, answered, reminded_at) through the script its event names | `visit.Visits.step` (acknowledged at once, the cards told after), `actions.Actions.tell_villa` (only a script the visit package defines: `villa_files.visit_scripts`) |
| The villa's replies under a visit's cards removed: at each step VESTA takes, and at the visit's close (quiet, a person's press, the tick), from the record read then (owner, 2026-12-23, #348) | `desk.visit_replies_gone`, `visit.Visits.clear_replies`, `alert_intake.AlertIntake.visit_record`, `visit_state.replies` |
| The siren of a visit: its question on its card only (an owner chat without the card gets the card first), cameras snapped into its sheet, its outcome a story line, withdrawn when a resident came home | `siren.Request.gate`, `visit.Visits.snap/offered/siren/decided/withdraw`, `approvals.Approvals.withdraw` |
| Does a step ring in a chat (a step that rings rings everywhere; a handover rings only where the chat holds no copy to edit; every other step is an edit of the chat's copy, else sent without a sound; a picture given again never rings, a card sent again with the siren's question always does): Telegram's send or edit, the tablet's quiet, the sheet's re-send, the siren's question. The thread is handed the step and decides from the chat's record (architecture review 2026-12-13, item 3: `ringing.py`'s tokens, the poster's "editable", the tablet's assumption and the `Rang` set carried outcome → siren → visit are gone) | `incident_thread.Step.rings(held)` (reads message_format.STEPS), applied by `IncidentThread.deliver` (`posting.Poster.post` hands it `step=`), `IncidentThread.tell` (the tablet's `quiet`, passed to `kiosk_messages.of_parts`), `picture`, `resend`; where one result put a card: `IncidentThread.one_result` (opened by `Outcome.carry_out`, a context variable per result) and `shown_now`, asked by `visit.Visits.offered` |
| The villa's own visit words while VESTA is away (`sensor.vesta_visit_words` in `homeassistant/packages/vesta_visit.yaml`: words.yaml's English, the desk's buttons, presses, closing options, moment). A blueprint cannot read a variable set in an included template, so no `vm_visit_words` (0.12.465) | `message_format.package_visit_words` (`python -m vesta_shared.message_format`) |
| A press on the villa's own buttons (`/visit_<option> <the visit's time>`, Telegram's 64 bytes) on a card VESTA took over: the villa's; its answer reaches the desk as a `step` with `answered` and no step | `button_data.villas` (handle_callback, `_too_late`), `desk.visit_intake` |
| A room's sound (kind `noise`): a line of an open visit, never an alert of its own nor a siren source; a drill (`visit.drill`) never offers the siren; the villa's reminder counted at any step | `desk.NOT_A_REASON`, `visit_intake`, `visit_siren` |
| A behaviour the villa sets itself (`input_number.vesta_<name>`, e.g. the reminder delay its Visit mode reads too): ONE value, shown and set on the Limits tab, set on the villa by the agent | `params.VillaParams.villa_setting`, `LimitsTab._villa_setting`, `Vesta.villa_setting` (requests_box `villa_setting`), `Actions.set_villa_setting` |

The tablet's card takes the visit's announcement by its key `visit:<id>` (agreement `vestaMessage.takes`): its photos
are the villa's own; the Agent pushes no photo list. Removed as dead (no blueprint sends it, read on the villa
2026-11-06): the alert's `snapshot` field, `result.snapshot`, the `snapshot.get` action.

An alert's Kiosk fault travels with its tablet record: each push of `incident:<n>` brings that fault up to date just
before it (`KioskMessages.fault` = `Tickets.follow`, its own time limit; a failure never holds the words), so the
card's name and "monitoring until" change with its words (owner's drill, 2026-11-07 10:56: 15s behind Telegram). The
repairs after the result stay for what only they do (a new fault, the story's lines once recorded).

## The page's shared pieces, each written once (owner's UI scan, 2026-11-10, 0.12.498)

What a tab's module no longer writes itself (`static/core.js` owns it): a save and its answer (`saveNow`: the toast,
or the reasons in the row's red box; `saveWith` for a card's Save button), the "Loading…" line (`loading`), a card's search (`searchBox`, class `search-box`), a card with something on its
title's line (`cardWith`), a card of tabs (`tabbedCard`), and a fit measured again when the width changes
(`measured`: Rules' role words, Skills' file line).

| Job | One owner |
|---|---|
| The theme: the stored choice, Auto following the device | `static/theme.js` (always writes `data-theme` on `<html>`; `app.css` holds the dark palette once, under `:root[data-theme="dark"]`); the header's switch is drawn by `app.js` with `core.segmented` |
| The version beside the title, on every tab | `server.index` (`{ver}`, `{ver_title}` in `index.html`); the Overview's answer no longer carries it |
| The jobs, devices and tools the Rules tab lists | `server.rules_view` (the routes `/api/jobs`, `/api/entities`, `/api/tools` had no caller and are removed) |
| A sent page's two palettes | `templates/page_head.html` (`{% set light %}` / `{% set dark %}`, each written once and used by the five theme selectors) |

Kept on purpose: the sent pages' style classes no shipped template uses (`btn`, `btns`, `faint`, `p3`, `p4`, `sw`): a
skill edited on a villa is kept by updates and may still write them.

0.12.499, the same scan: the pager's words are "‹ Previous / Next ›" unless the caller says the list is newest first
(`core.NEWEST_FIRST`: Overview's jobs and changes, Costs › Every run); one page size (`PER_PAGE`, ten; its unused
fifteen is gone). The Costs chart is drawn at its own box's width and again on a width change (`core.measured`).

0.12.500, the same scan's eight leads:

| Job | One owner |
|---|---|
| A moment's words | the server (`UI._said` → `vesta_shared.timeutil.said`, the villa's zone, the messages' format); the page prints what it is given and formats no moment (`core.when` is gone) |
| Where the page is | the address, `#tab/place?section=tab`: written only by `core.address` (at `go`, `placed`, a `tabbed` press), read once at page open by `core.opened`; an unknown or cut address opens Overview. A tab says its own place with `core.placed(...words)` (a skill and its file, Costs' period); `page.here` is gone, Limits' Back is `go(b.tab, b.place)` |
| The colour of "Who is told" | `limits_tab.TOLD` (words and chip together); the page no longer reads the words to pick a colour |
| A job's time, picked | `when.PICKS` and `Spec.picked()` say what is offered and what is chosen; `limits.js` `timePicker` draws it and sends back the text the scheduler reads. A job with a `kiosk` key offers its hour only (`picks: None`): `skills.py` refuses anything but a daily time there |
| A sentence in a table on a phone | the cell class `words` (`paged` cells `{v, cls}`): left, across the card, no label |
| A figure's size | `--figure` on `.figures` (one value for the letters and for the column's least width, so a figure is never cut) |

The same scan, one definition per look (owner, 2026-11-10: "only 1 definition for all similar UI elements", so that
"changing 1 code will naturally waterfall"): a tab's module writes no class and no markup of a shared piece;
`static/core.js` builds it and `static/app.css` styles it once.

| Piece | Built by (`core.js`) | Styled once (`app.css`) |
|---|---|---|
| A status: a pill, a note over what it is about, a legend dot | `chip(words, status)`, `note(status, title, words, actions)` (`problemsBox` is the red one, `jobsBanner` an amber one), `dot(status)`. A status is a NAME of core's `STATUS` table (`""` fine, `warn`, `alert`, `gray`), which is also what `history.CHIPS` and `limits_tab.TOLD` send | `--status` and `--status-soft`, set by `.warn`, `.alert`, `.gray` and read by `.chip`, `.note`, `.dot`; the soft tints (`--warning-soft`, `--danger-soft`) are mixed from the palette's colours, so the dark theme follows. Red is "needs attention" only: a tool switched off or never available is grey, a skill that works without a tool is amber |
| A button | `button(kind, attrs, words)` (`""` outlined, `primary`, `danger`, `icon`); the small pill `pillButton` (`moreButton`, Offline Test, "All N files"); `backButton`; `fileButton` (a page button over a hidden file input) | `.btn`, `.pill-btn` |
| A switch | `toggle(on, change, label, {words})`, Limits' word lists included | `.switch` |
| Choose one of several | `segmented` (View / Edit, the header's theme switch) | `.seg` |
| Tabs | `tabbed`, `subTabs`; the top tabs are `index.html`'s | `button[role="tab"]` |
| What is chosen | | three looks: a tab (its underline), a choice (`.seg button.on, .dropdown-option.on, .picker-row.on`), a line of a list (`.skill-item.on, .files button.on`) |
| A card, its title, a heading inside it, a group | `card`, `cardWith`, `heading`, `group`, `folded`; a title's count is `counted` | `.card h2`, `h3`, `.group` |
| Nothing to show | `none(words)`, `DASH` | `.none` |
| A field and its hint | `field(label, input, hint, after)` | `.field`, `.muted` |
| A table | `table`, `paged`, `editTable` | `table.rows th, table.rows td` (one padding, one line under each row); the column headings' look is written once, for a table, a phone card's labels, a run's steps and Compare's sides |
| A file shown | `viewer.js` | `.file-view` (the box), `.md-view` and `.yaml-view` (what is in it) |
| A figure's words | `usd`, `seconds`, `lastDays`, `plural`, `capital` | |

Every size is one of the `--text-*` steps (a formatted file's own headings and code are sized from the text around
them). Left as they are: the Overview's "what the file holds" ticks (a list to
tick beside lines that cannot be, not an on/off setting) and `(file)` inside the Rules tab (a link in a tab).

Not renamed on purpose: Telegram's messages and the AI's instructions still say "VESTA Kiosk" (`message_format`,
`kiosk_told`, `villa_recipients`, `tools`, `tickets`, the starter skills); the page's own texts say "VESTA UI".

## One module sends, records and replaces every copy (architecture review, 2026-11-20)

`IncidentThread.deliver(thread, chat, text, parts, limit=, step=, keyboard=, …)` is the one way a copy of an incident or
an approval request reaches a chat: handed the step (`Step`: incident, stage, mark), a step that does not ring told on
the incident's own copy as text (no file, no reply) — a quiet step or a handover — is an edit of the chat's copy
(`restep`) where it holds one, else it is sent (with its sound for a handover, `Step.rings`) through the thread's adapter (`send` / `edit` / `delete` / `media`: `delivery.Delivery` in the engine, its
`send` Telegram off too; the tests' fake Telegram under it), its id and what it shows recorded at once
(`state.add_incident_sent`), then made the chat's copy under the incident's lock (`_post`); not taken, the tablet is
told (`tell`). `resend` and `picture` send through the same private `_send`; `_retire` is the one "delete, else a
pointer to the newer one". `posting.Poster` lays the copy out and names its step, nothing more (2026-12-13: the
thread decides whether it rings). A copy sent
and never recorded (a stop in between) goes at the next post, close or housekeeping pass when its chat holds a record
(#199), and BECOMES the chat's record when it holds none (an approval's copy, an alert's first in a chat: before, no
close ever reached it). `incsent:` rows are {id: what it shows}; the list of ids 0.12.522–0.12.524 wrote is still read
(ids with nothing kept: deleted as before, never recorded), and a release of then reads the new rows' keys as the same
ids. Other modules ask the thread (`chats`, `card`, `cards`, `parts`, `settled`, `settled_everywhere`, `answering`,
`replaced`, `held`) and never read a record's keys; `own` records a pressed request sent before 0.12.128 as its one
copy.

## A skill's words and "which device" have one reader each (architecture review part three, 2026-11-20)

- **The villa's copy of a skill's words at run time**: `vesta_shared.skill_words.words(skill, key)` reads the skill's
  words.yaml in the villa's own folder, where the live skills put it (`Skills.folder`, set by `Vesta.__init__` through
  `skill_words.use`: none for a skill switched off, refused or deleted), read again when the file changes (mtime and
  size). The visit's bottom line ("monitoring until …", `status_words.monitoring`) reads it. `villa_files.ALERT_DESK_*`
  (the starter folder) are read by the build-time writers alone (`jinja_words`, `package_chats`, `package_visit_words`);
  `message_format.desk_words`, which read the starter copy once for good, is gone.
- **Which devices a person means**: `KnowledgePack.places(where)` and `KnowledgePack.meant(what, where, domains,
  leave_out)`, beside `device_of`, with `knowledge_pack.fold` (case, accents, `_`). The area decides (owner,
  2026-10-05). villa-concierge `find` is `meant` without the system, network and auxiliary-meter families; investigate
  `meant` reads it first and asks Home Assistant's search only for what the pack does not name (no pack, an entity the
  pack leaves out), then adds its own neighbours (same physical device, powered devices in the same room).
  tests/test_device_meant.py holds the two skills to the same answer.

## A fault card's fields in one table; one reader of a stored moment (architecture review part three, 2026-11-20)

`vesta_agent/fault_card.py` owns `FIELDS`, one row per field of a Cockpit fault the agent keeps current: its
`Problems.card` name, the agreement's name (`ticket.fields`), the state it is written on (open, closed, any), and what a
missing wanted value does (kept, or taken away); a row may say how the value is worked out (the alert's priority only
with its number, the title's pattern only on the agent's title) and which held value is a person's (a note not begun
"What to do:"). `held(ticket)` is what `kiosk.fault_of` reads under the card's names (`number`, `priority`, `pattern`,
`old_note` for the note…); `changes(want, held)` the fields that differ, of those written on the fault's state;
`write(changes)` the single Amend, which reads the ticket again as it stands. `tickets._converge` keeps the repair's
order (reopen, bring up to date, resolve, the closed fault's watch) and adds the title and the Telegram lines
(`kiosk.retitled`, `kiosk.noted`: steps, not fields); `kiosk` keeps the HTTP. A new field is one row.

`timeutil.moment(value)` is the one reader of a stored moment (aware; "Z" read; zone-less is UTC; None when none) and
`timeutil.before(a, b, or_same=)` the one comparison; `past.changed_at(row)` is a state row's moment through it. The
private `_moment` / `_when` / `_instant` / `_epoch` / `_at` copies went (tickets, problems, kiosk, notice, status_story,
missed_at_start, past, history_memory, ha_client, demand, alert_watch, visit_state, the alert desk, the reports'
playbook, the recheck); chat_facts, tickets, status and the store compare moments with `before`, never their text.

## What an alert follows, and the agent's contact with the villa: one owner each (architecture review, 2026-12-01)

- **Which alert already has this device's problem: `vesta_shared.alert_cover`.** `named(inc)` is the one reading of
  the entities an alert names (its notes' `entities`, then its `entity_id` split on the desk's commas); `HAS_IT` the
  stages in which an alert still has its problem (open, clearing, awaiting its read-again, held "Not a problem");
  `KINDS` what each kind asks of the alert and of the entity (offline: an alert about "unavailable", every device it
  names; battery: an alert not about states, a device whose battery entity it names); `followed(store, pack, now)`
  answers every kind at once. `endings.alerted_offline` and `endings.alerted_battery` went: they read an alert two
  ways (open only and the id whole; every stage and the id split), and the battery one knew only a level sensor while
  the villa's Low battery Automation names the "battery low" flag, so 0.12.547's hand-over never happened on the villa
  (#221). `KnowledgePack.battery_entities()` is the levels and the flags (`battery_flags`, device class battery with no
  level; PACK_RULES 7). `endings.HANDED` is one row per kind (the fault's rules, its closing note): a new kind is that
  row and a row of `KINDS`. `endings.Holders` keeps its fields, filled from `followed`.
- **When the villa was last heard, since when it is silent: `vesta_shared.villa_contact`.** `heard(store, at)` is the
  socket's beat; `started(store, at)` marks the agent's start in its own row and returns what was last heard before
  (the catch-up's window), in the one right order; `silent_since(store, now, minutes)` counts from the later of the
  two; `in_contact` is what "back online" needs (a restart during a real silence does not say the villa is back).
  `app.main` calls `started` before the scheduler exists, with or without the villa's address set; the desk's tick
  asks `silent_since` and no longer reads the row. The start line of 0.12.549 (a beat in `main`, right only while no
  `await` stood before it) went. Tested through the desk with no event loop (test_alert_desk).

## What stops a question asked in the VESTA UI: known before someone asks (2026-12-04)

- `vesta_agent/ask_health.py`: `AskHealth.look()` reads three links and answers sentences a person reads, [] when all
  work: heard and aloud from the villa's voice settings (`reader.voice_pipeline`: its `stt_engine` / `tts_engine`
  entity reads "unavailable" or is gone), answered from Anthropic (`probe`: its list of models read with the key, no
  token spent: refused key, not reached) and from the turns (`Turns(ended=…)` → `turn(problem)`: no credit lasts until
  a turn works). Only what is KNOWN broken is said: a failed read of the villa keeps what was known; voice settings
  that name no engine are not an outage. `watch` looks every minute; at each change `app._ask_changed` beats the Kiosk
  at once, and every regular beat carries the list (`Kiosk.heartbeat(ask=…)`, agent-contract.json
  `heartbeat.fields.ask`). The Kiosk draws it on its "Ask VESTA" button. Tested in test_ask_health.

## Whether the AI can answer: one memory; which devices an alert names: one reading (architecture review, 2026-12-05, 0.12.554)

`vesta_agent/ai_link.py` (`AiLink`) is the one memory of the AI's lasting problem (`api_errors.LASTING`: credit, key,
no key, offline). Every run reports to it from inside `runner.run` (`runner.LINK`, set by the app), so the photo pick
and the translations no longer go round it; `ask_health` asks it each minute (`look`: no key without asking; the
models list read through `api_errors.classify`; while no credit, a one-token question every `CREDIT_PROBE_S`). The
`Turns(ended=…)` hook is gone. `AskHealth.watch(ai_changed=…)` calls `app._ai_changed`, which tells the owner a problem
that needs them (`_tell_owner`, same 12-hour pause) and, once told, "The AI answers again" (`OWNER_TOLD_OPEN`). The
voice's "heard" is whichever was seen last: a change in the voice settings' speech-to-text, or a spoken question's
outcome (`Transcriber(spoken=…)` → `AskHealth.spoken`). Which entities an alert names: `store.entity_names`, read by
`alert_cover.named` / `named_in`, `store.alerted_states`, `Incidents.entities` and the desk's `expected`, `held_said`,
`still_there`. Tested in test_ask_health, test_alert_names.

## A villa message about an alert closed already: one rule (architecture review, 2026-12-13, item 1)

The owner's #308 rule (2026-12-12) held only for the late all-clear: the automation giving up on an alert a person
closed (#117) and a lasting repeat after "Not a problem" (#201) still made the villa's message the card, a fresh
message repeating the old close.

| Job | One owner |
|---|---|
| What happened, in the desk's words: its problem over (`ended()`, "Cleared on {time}."), its automation no longer watching it (`stopped_watching` back to normal, else words.yaml `stopped_watching_late` with its moment), its problem still there (the "lasting" step's words, "Still there on {time}."); a person's close only, the desk's own close said its end | `desk._after_close`, `_gave_up`, `_still_there` → `result.closed_already(happened=ENDED / GAVE_UP / LASTING, words, since)` (`result.LATE_STEPS`: the step each is); `ha_message` still takes `as_it_stands` and `after_close`, an older desk's shape only (a desk a villa edited imports this engine's `vesta_shared`: test_alert_card_runs drives that shape) |
| What such a message does to the cards: every card stays and says the words after the close it shows, quietly, a later word replacing the earlier (an end or a giving up: every copy, before the villa's message comes; a lasting repeat: the copies where the villa's message came, its step then recorded there and redrawn where it is meant, #201); the villa's message goes where a chat holds a card and is taken over saying the same line where it holds none; the tablet's card always. A desk from before (`after_close`, `as_it_stands`) is read onto the same kinds | `closed_already.ClosedAlready` (`said`, `villa_messages`, `stands`, `happened`), called by `Outcome.adopt_ha`; applied by `IncidentThread.after_close` and `leaves_card` |
| The close a card shows (a note drawn with no step of its own; a word said after it kept apart) | `closed_already.close_said` (read by `after`, `stands_in`, `IncidentThread._finish`); `Outcome._close_shown` and `IncidentThread.stands` are gone |

Nothing here reaches a siren: the module edits copies and deletes the villa's message. Tested in
test_alert_card_runs (each kind: the card kept, nothing sent, the villa's message deleted, the tablet's card the same).

## Change every copy of an alert: one routine (architecture review, 2026-12-13, item 2)

Eight changes (close, its watch's end, the end after a close, a take-on, an unsettled press, a step's quiet copies, a
new heading, a new body) each picked the copies by their own mix of settled / interim / finished / gone / mid and
repeated the rest. Only the close and the end after a close changed the tablet's card when no chat held the alert, so
with Telegram off "Ticket opened", the watch's "Closed on …" and the could-not-be-done note never reached it; the
card was told once per chat, drawn from whichever chat came last.

| Job | One owner |
|---|---|
| Every copy of alert N shows a change: which copies (`which`), what each shows (`draw` → `Shown`: parts, marks, buttons), its heading as the incident stands now and its words in the chat's language, shown with the owed retry, the tablet's card told ONCE after every copy; the card as the only copy (`CARD`, chat 0) when no chat holds the alert (`NO_CHAT`) or no copy was drawn (`NONE_DRAWN`), carrying its own marks (`CARD_MARKS`, kept in its record by `tell(marks=)`, cleared by a new step) so each change's `which` holds for it as for a chat's copy | `IncidentThread._every_copy`; `close`, `_finish`, `after_close`, `restate`, `unsettle`, `sync`, `_reheaded`, `rewrite` are each a `draw` and a call (`_tell_alone` is gone); `_live_keyboard`: the buttons a copy shows |
| The buttons of the tablet's card when it is the only copy (a take-on keeps Done and Need help), and the skill a press on the tablet's card answers with: the skill any chat's message was sent by, even one Telegram never took | `state.alert_skill_anywhere`, read by `AlertButtons.still` (chat 0) and `AlertButtons.press` (`anywhere`) |

A press on the tablet's card with Telegram off was "Unknown button." (the skill was read from the chats holding a
copy, none). Tested in test_kiosk_messages (Telegram off: taken on, its watch's end, a refused Open Ticket, each on the
card).

## An alert's Status kept once; the VESTA UI card drawn from the alert (architecture review, 2026-12-14, item 2)

Since 2026-12-07 each Telegram chat shows one bottom line, yet every copy's heading still kept its chat's own list of
Status lines (`history`) and everyone's (`story`), recomputed at every step, and the tablet's card told the list of
whichever chat was drawn last (the card in French, losing Done and Need help, back to an older step #201, told once per
chat). The owner (2026-12-14) chose that the per-chat lists go.

| Job | One owner |
|---|---|
| The incident's ONE story (every line, whoever it went to, in English) | `state.incident_history`, drawn by `status_story.lines` (no `roles` / `chat` any more) → `Notices.story_lines`; the Kiosk fault's lines `Notices.story` (`status_story.fault`) |
| How many latest steps a bottom line says (its Status leaves them out): the notices recorded since its step was drawn (a visit's line seen after them keeps them in their time, #177), and the line it folds into when drawn before its record | `Notices.left(incident, said)` (replaces `story_of`, which compared each copy's list with every count until one matched) |
| The tablet's card: its latest step (`_latest_step`), the incident's story (`Notices.everyone` puts `story_lines(…, left(said))` in the card's parts as `story`), everyone's "To:", the buttons of every copy still answering (`_card_keyboard`); told again when a change drew no copy (`_every_copy` → `retell`: a story line no copy shows) | `IncidentThread.tell`, `kiosk_messages.of_parts` (reads `p["story"]`) |
| Which chats a step is meant for (the owner's group is not edited at the FM's reminders, #201) | `Notices.meant` → `status_story.seen_by` (unchanged) |
| A copy's heading: title, "To:", word, language, day, until — no lines | `layout.head(title, to, word, lang, day, until)`; `Notices.heading` (`before` still sets its "To:" and word) |

Migration: a heading recorded with `history` / `story` (or as text with "- …" lines) is read by `layout.head_of`
without them, its `day` taken from its first line when it kept none, so an open alert's copy renders the same; the
record is rewritten without them at its next change. `Notices.refold` (a history recorded once per repeat, before
0.6.447) now only folds the story and the card is told again; no Telegram copy changes. Telegram's bottom line no
longer reads lasting repeats from a list (`layout.bottom`): since #210 "Not a problem" closes at once (title word
"closed"), and the close says "Still there on …" itself (closed_already). Tested in test_one_saying,
test_repeated_step, test_status_moments and the card checks of the tests that read `helpers.story` (the card's story,
then the chat's bottom line).

## The Agent's background work: one owner, finished before a stop (architecture review, 2026-12-14, item 3)

Nine parts each kept their own set of background tasks and a stop waited for three of them (the villa's messages, a
tablet question, a scheduled job, plus Home Assistant's events through `also`). Two things could be cut half way: the
VESTA UI card's latest change (the owed copy was marked paid when a newer one was drawn, the newer lived only in memory
until the Kiosk kept it: a close cut this way left the card as before its close) and a visit's choice of photo (a late
choice deleted the frame the visit's record still showed before `_late` put the kept one in place).

| Job | One owner |
|---|---|
| Every background job started and kept, with a name and whether it must finish before a stop; `idle(*names)` for the tests; at a stop the jobs that must finish given `app.STOP_FINISH_S` (those they start too), then cut, the rest cut after them, the cut named in the log | `background.run` / `keep` / `idle` / `stop`, called by `App.finish_running` |
| Must finish: a villa message, a Home Assistant event, a tablet question (and its answer's sound), a scheduled job, the VESTA UI card's push, a visit's photo choice / its late placing / its red mark, the fault repair beside a result. Cut (owed by their own part): a chat job (`ChatJobs.recover`), an approval's device followed (`Approvals.resume`), a translation (made again at the next card), a page request, the devices' re-read (read again at start) | each part's `background.run(…, finish=)`; a part's per-key map stays where it dedups (kiosk_messages `_running`, scheduler `_running`, translation `_running`, visit `_picked`) |
| A card copy is owed until a copy of its key is kept: paid only after a push succeeded with nothing newer waiting; a push cut by a stop owes what it carried (or the newer copy waiting); the owed's pass never sends an older copy over one on its way | `KioskMessages._drain` / `_pushes`, the sender given to `KioskOwed.sends` |
| A late burst choice points the visit's record at the kept frame (or drops the step's photo) BEFORE any frame is deleted; `_late` then only redraws the pictures | `Visits._repoint`, called by `_choose` then `_late` |

`messages.settle`, `approvals.idle` and `visits.idle` are gone (the tests wait on `background.idle(name)`); `tablet.idle`,
`chat_jobs.idle`, `translations.idle` and `scheduler.idle` wait on it by name. Tested in test_kiosk_messages (a stop
with the card's push in flight: owed, sent at the next start) and test_visit_burst (a stop during a late choice: the
visit's photos all exist).

## What Telegram answered, understood once; a copy that did not go out is owed (architecture review, 2026-12-14, item 1)

An edit answered True / False / GONE, a delete True for "already gone", a picture four words of its own, the buttons
no "gone", and a send only raised. The thread owed a refused edit for two hours, but a first copy refused on a hiccup
was owed nothing (that chat had no card while its "To:" named it), and a picture for a card deleted in its chat was
tried again at every new photo of the visit.

| Job | One owner |
|---|---|
| What one call about one message means: SHOWN, UNCHANGED, GONE, NOT_MEDIA, REFUSED (this chat, until a person acts), FAILED (for now), MAYBE (a send with no answer: it may have arrived) | `telegram.Said` (true only for SHOWN / UNCHANGED), decided by `telegram.said(TelegramError)`; `TelegramError.said`, `.maybe` set by `_call` |
| Why a send did not arrive, for whoever needs it | `Delivery.send_said` / `TelegramChats.send_said` (the thread's `send` adapter); `send` stays id or None |
| What is owed: ONE record per chat copy, a missed edit or a missed send (`unsent`: the copy, ringing as its step did), only for FAILED | `IncidentThread._owe`, `_owes`; a chat with no copy gets a record with no message id, which every change draws as a copy (`UNSENT_MID`) and no reader counts as held (`chats`, `settled_everywhere`, `_card_keyboard`) |
| Sending what is owed at housekeeping, as it stands then, within `owed_for()`; given up when late, settled meanwhile, refused or perhaps arrived | `IncidentThread.catch_up` → `_send_owed` / `_unowe` (`state.drop_incident_message`) |
| A "gone" answer marks the copy gone at once (an edit, a picture) | `IncidentThread._show`, `picture` |

A send that may have arrived (MAYBE) is never owed: sending again made a second copy nobody records (#199). An owed copy
goes as text: its picture comes with the visit's next photo (`picture`, "not_media"). Stored records without `unsent`
load as before. Tested in test_owed_copies (the real adapter's outcomes; the thread with the fake Telegram).

Review fixes (2026-12-14): a 4xx that refuses the message as it is (too long, bad markup, past 48 hours) is REJECTED,
never owed; a connection never made (aiohttp.ConnectionTimeoutError, ClientConnectorError) is tried again, nothing
went out. A retry's failure is logged quietly (`send_said(retry=True)`), never recorded again. A ring owed is kept by
a quiet step that comes first (`deliver` sends it with its sound). A copy Telegram took but nobody recorded becomes
the card at housekeeping instead of a second copy (`_send_owed`). An approval whose copy is owed waits as pending
(`IncidentThread.received`: a card held or owed — one answer for `Approvals.ask` and the siren's question,
`Visits.offered` → siren.py): its expiry settles the owed copy, which is then never sent. A card sent again to a chat
holding none (`resend`, the siren's question) that Telegram did not take for now is owed too, its buttons with it.

## The answers after a press, in each chat's language (architecture review, 2026-12-14, item 4)

Owner, 2026-12-14: "do the recommended ones" ("should the pop-ups after a press follow each chat's language, like the
card's Status? Recommended: yes."). Every answer to a press (the toast, and the line a fault offer's press leaves) is one
entry of `vesta_shared/press_words.ANSWERS`, written in the ten languages of `status_words.LANGS`; `press_answer(kind,
lang, **values)` fills it, a language an entry lacks reads the whole answer in English. `app._pressed` reads the chat's
language once (`Notices.lang`, the People list's) and hands it on the `Press` (`p.lang`); `Actions.decide` takes it for
its toasts. One situation, one wording: "Already decided" and "Already continued" are "Already answered."; "Unknown
button." and "belongs to another chat" are one entry each. A label inside an answer ("Done: noted.", "press Done or Need
help") is the button's own label in that language (skill.yaml `labels`), else the whole answer is English.

An approval's outcome ("Refused on … by JM. Nothing was done.") has each language's words in `press_words.OUTCOMES`
(`approvals.note(lang=)`, `note_in`): a request's copies each read their chat's (`IncidentThread.close(note_in=)`), and a
visit's siren line (`Visits.decided`) puts each language's outcome after that language's question, a language without
one reading the whole line in English (it put the English outcome after every language: "Sirène proposée … refused on
…"). "blocked" stays English (its reason is the rules'). A press on a closed alert answers "Already answered." (it ran
the desk's answer again: the desk's close leaves a copy without buttons, never marked settled). Tested in
test_visit_story (a French chat's press on a retired button, a Done twice, a siren refused) and test_people_routing.

Review fixes (2026-12-14): every close of a request takes `approvals.closing(state, …)` ({note, note_in}): the press,
an expiry, a withdrawal and a restart alike (only the press had each language's). A report button's answers
(`tool_access.start_job_off(lang=)`, `AiJobs.start_without_ai(lang=)`, `being_made(lang=)`) are press_words' too, the
pressed message's line with them; the setting's place, the report's name and its button are written as they are. A
role inside an answer is a value (`role="fm"`), named by the role's setting in English and by status_words.who in the
others, never typed. A copy on record pressed after its alert closed is settled, its buttons gone
(`IncidentThread.settle_pressed`). The tests compare with the table's entries, never with typed translations.

## Times in a card's Status written one way, past midnight too (architecture review, 2026-12-14, item 5)

Owner, 2026-11-07: a Status moment on the alert's day is its time alone, on another day "14/12 00:05". A visit's siren
line (`Visits.offered`, its outcome in `Visits.decided`) and the alert desk's visit lines (`desk.py`: `_span`, the lock
lines, "Expected: … came home at", a reminder's "what changed") wrote the bare clock, so a visit of 13/12 23:55 read
"Siren offered to the Owner 00:05" and a span "23:58–00:03". Each now carries the whole moment (`moment_label`), and
`timeutil.status_moments` shortens it when the card is drawn, on Telegram and the VESTA UI card alike ("23:58–14/12
00:03"). Photo captions (sheet, album) keep their bare clock: they are no Status. Tested in test_visit_story (a visit past
midnight: its siren line and a span across midnight on the chat's copy and the VESTA UI card).

The word before a moment, one place (review of item 5, 2026-12-14): `timeutil.status_moments` reads a moment after
either of a language's two words (status_words `on`: "on"/"at", "le"/"à", "am"/"um", "el"/"a las", "il"/"alle",
"op"/"om", "pada"/"pukul") and writes "at 18:35" on the alert's day, "on 14/12 at 00:05" on another ("le 14/12 à
00:05"), whichever word the line was written with: no line reads "à 14/12 00:05" or "at 07/11 00:04" any more. A span or
a list says its day once ("on 07/11 at 00:01–00:04", "21:56, 22:26"). A step line's own moment (`status_story.shown`) goes
through the same rule, written whole first. The desk's English siren line reads "Siren offered to the Owner at {time}"
(its other languages had their word already). Tested in test_visit_story (a visit past midnight, in English and French).

## No "What to do" line on any card (owner, 2026-12-18)

Owner: "in all cards: remove the redundant line: What to do … useless information". The alert desk's routes have no
`check` (rules.yaml) and `desk.details` is the villa's message alone, so every Telegram card, its later edits (rebuilt
from `details`) and its villa message say no "What to do"; the night check's P2 message (`nightly.told_now`) neither.
Gone: `desk.carry_check`, `Problems.check_of`, `Problems.card`'s `todo`, the fault note's `result.fault_note` label and
the tasks' `check_text` writes. The repair takes the agent's old note off an open fault (`fault_card` row `old_note`:
a note begun "What to do: " or "Check: "); a person's note stays. Kept for a skill edited on a villa (updates keep
it): `Notes.CHECK`, `result.fault_note` (returns None), the ignored `check` of `open_task` / `reopen_task`, and
`result.fault(check=)`, which titles a fault that has no title. Tests: test_comes_back, test_fault_card,
test_fault_steps, test_problems, test_p2_cleared.

Then (owner, asked whether the weekly report's on-site advice goes too: "yes"): no report says what to check or do on
site. The night check's `rules.Finding` has no `check` and stores none in a finding's detail; a detail stored before
(`detail.check`) is dropped when the finding is written again and never read (`problems._without_check`: neither
`open_problems` nor its figures carry it). The reports skill's playbook entries have no `check`, `playbook.py` carries
none on a clue or a list line, reports.yaml's weekly `todo` asks no `check` sentence, and the page's "Do this week" line
says only the reading and the question to ask (`.act`: the `ask` alone). A villa's own playbook entry still giving
`check` is not read. Kept: the investigate skill's "to check" (an investigation's own account). Tests:
test_night_and_reports, test_problems, test_missing_devices, test_hidden_in_rule.

## What holds the app's memory, and what a start costs (measured 2026-12-23)

Measured with the image run as the Supervisor runs it (host network, `tests/fake_remote.py` as the villa, a key
Anthropic refuses), 75 s after the start: `docker stats`, and each process's private memory from
`/proc/<pid>/smaps_rollup`. Six Python processes: the HA MCP sidecar 108 MB (ha-mcp's own framework: one tool module
instead of 42 frees 8 MB, the allocator's settings nothing), the engine 85 MB, the UI 36 MB, and the three host
programs that keep them running (the slot 14 MB with its self-test, the UI's 9 MB, the sidecar's 6 MB). 255 MiB in all.

- **The AI's library is loaded at the first AI run** (`runner._sdk`), never at start: it was 42 MB of the engine and
  1.5 s of its start. A run's tools are plain records (`tools.Tool`) handed to the library in `runner.build_options`,
  the one place a run's MCP server is made, so building tools loads nothing. Engine 85 → 37 MB, the app 255 → 214 MiB.
- **A key Anthropic refuses starts no AI program** (`runner.key_refused`): the run asks Anthropic's list of models
  again (`AiLink.look`, no token) and, refused again, is recorded and answered as that refusal: the row the program's
  own refused run left (no token, no cost, one turn, "api error 401" from `AiLink.status`). Each such run used to
  start the AI program for nothing (182 MB for 190 s against a stand-in answering 401) and loaded the library for good.
  Only a key refused before AND now: no key at all, or Anthropic not reached, starts the program as ever. The library's
  first load runs in a thread (`asyncio.to_thread(_sdk)`: the loop stood still 2.5 s, now under 30 ms).
- **The image carries the compiled Python of what a start loads** (the Dockerfile's note): the sidecar answers after
  6 s instead of 12.6 s, the UI after 2 s instead of 5.4 s, the engine starts at 8 s instead of 15.4 s; 214 → 198 MiB.
  The image is 39 MB larger (605 MB).

## A skill's script is not the agent (security audit A3-1, 2026-12-25)

A skill's script ran as root inside the app, like the agent: it could read every token, ask the HA MCP sidecar for
anything, and rewrite the rules that bind it; an imported skill naming `every_5_min` started within five minutes.

- **One place a script starts**: `skills.run_script` (the AI's `run_skill_script`, a schedule, `every_5_min`, a hook, a
  reply, `before_answer`, the page's Offline Test: all through `script_run`). It starts the script as the image's
  unprivileged user `vesta-skill` (uid and gid 9583, fixed in the Dockerfile; `vesta_agent/script_user.py`). The agent
  not root (tests, a developer's machine): no switch. Root and no such user: no script runs (exit 126, said).
- **What that user has**: read of the agent's code, the skills, `/config/agent`, the pack and the agent's records;
  write of the folder it runs in (the out folder or the run's own, with the files and folders directly in it), and of
  two files, the skill store and its journal. The store's folder stays root's: `vesta_shared.store` opens with
  `journal_mode=TRUNCATE` so the journal is emptied, never deleted and made again. EVERY opener of the store goes
  through `Store`; one that deleted the journal would stop the scripts' next write.
- **What it has not**: `/run/vesta` (0700), `/data/options.json` (0600) and s6's copy of the container's variables
  (0700), closed by `vesta-entrypoint` at each start; root's `/proc/<pid>/environ` (the kernel's rule).
- **The sidecar's address is a secret, new at each start** (`contract.sidecar_path`, `/mcp-<64 hex>`): in
  `/run/vesta` only, in the redaction list, never told to a script. A script is given the agent's read-only door
  (`vesta_agent/ha_read_door.py`: a local server in the agent's process, its own random path), which passes on a
  request only when `read_guard.read_only_refusal` allows it, the rule `McpClient` applies to itself; a tool whose
  answer the client must cut (`RESULT_KEEP`) is refused there. `VESTA_HA_READ_ONLY` stays, as the client's manners.
- **An imported skill with scripts starts switched off** (`ui/setup_copy.hold`, policy.yaml `skills_off`, the page's
  own switch): `Skills.own_scripts` says which scripts no release shipped. A starter skill as released, and every
  skill already installed, stay as they are.
- **What a script leaves is not trusted**: a link in its folder is removed when it ends (`script_user.after_run`), and
  an attachment is sent only if it is a plain file (`script_user.plain_file`).
- **A script ends whole** (review, 2026-12-25): `run_script` starts it as its own process group and stops the group
  when it ends or takes too long, so a program it left running plants nothing after `after_run` cleaned; `after_run`
  cleans the whole out folder, the folders below it too. A program that leaves its group on purpose (setsid) is not
  stopped: the next two lines are what holds then.
- **The agent opens a file of the out folder one way**: `script_user.open_inside(folder, name)` (and `read_inside`,
  `write_inside`, `remove_inside` on it): no part of the name through a link, never outside the folder, a plain file
  with one name; `script_user.read_file(path)` for a file known by its whole path (a page to send or keep at the Kiosk,
  a chat's notes): no link on the way but root's. Used by `take_run_file`, the voice message and its WAV (which must be
  in the out folder), the spoken answer's files, an alert's event file, `save_file`, every attachment and page read.
- **Root's Python never imports from a folder a script writes**: the pack build (`app._build_pack`) runs in the
  agent's code folder with `python -P` (it ran in the out folder, first on `-m`'s import path). The other starts: the
  agent and its page in `/opt/vesta/agent`, the host's programs from `/usr/bin`; a script itself runs as the script user.
- **Known limits.** A standalone deployment's page
  answers local programs (`UI.allowed`), so a script there can use the page; the Home Assistant app accepts the
  Ingress gateway alone. A skill file changed through another Home Assistant app runs with the same limits, not
  switched off. The real separation is checked in the built image only (`tests/container_test.sh`, sections 1, 5, 6).

## What the villa is told of an alert in hand; the villa's package files: one owner each (architecture review, 2027-01-01)

- **`vesta_shared/in_hand.py`.** Which alerts are in hand is the alert desk's (`desk.in_hand`: chased, on hold, taken, Not a
  problem while it lasts). Which run was told, for how long, when again and when it is over is this module's (`told` after
  any result, `looked` at the 5-minute look), with its three notes. `UNTIL_OVER` says what the LAST telling was: a
  reopened alert told for a while again clears it, so its close is said to the villa and the problem back rings. An alert
  on hold (held_while_expected, or listed on another's card) is in hand: its rule's repeats no longer ring.
  A rule started again by a reload on an alert in hand sends nothing and says `sent: false` in its event
  (`desk.unsent`, 2027-01-01): nothing new whatever its age, its new run told. A Done not read again yet is not reopened
  by it. An Agent older than 0.12.629 does not know the field and sends the alert itself past the 2h cooldown: the
  blueprints that say it are saved only once it is installed.
  "Not a problem" is kept at the villa too while it lasts (`result.still_in_hand`, 2027-01-01): its run hears "until it is
  over", then an event naming no run keeps the alert for 35min, told again by each look that sees the problem
  there. A look that reads it over empties it for good (most blueprints send no all-clear): only its next alert keeps it again.
- **`McpClient._packaged(key)`.** The one reader of the villa's package files (`read_guard.PACKAGE_KEYS`: automation,
  schedule). ha-mcp names only what is made on screen: helpers whose state says all are read from it (HELPERS_BY_STATE),
  a schedule's hours from its file. A new kind kept in files is a key here, never a second reader.

## The villa's alerts handed over: one owner (architecture review, 2027-01-02)

- **`vesta_agent/handover.py` (`Handovers`).** Each alert once, in the villa's order, with the villa's own messages, handled
  to its end. Three ways in: `heard` (live), `back` (connected, or again), `unfinished` (every 5 minutes); the turn, the tries, the
  stored keys (`alertseen:`, `alertopen:`, `hasent:`) are its own. `app._handle_critical` only runs the skills.
  `missed_at_start.py` stays the reader of the villa's traces, `alert_intake.py` what makes one alert ready.
- A handover counts by its OWN moment, never its run's start: a run lasts as long as its problem. The runs read are those
  started since, still going (`current`), or of an automation with an alert open (`Incidents.open_rules`).
- An all-clear heard live during a catch-up is kept until it ends: an older alert of its run taken in after it is closed by it.
- Left as it is: an alert the villa says is over while the agent starts is still told, then closed, as one missed whole.

## The Automations tab: the villa's package automations, their settings changed in the file (owner, 2027-01-02)

- `vesta_agent/package_automations.py` reads every automation built on a blueprint in `packages/*.yaml`, checks a value
  against its blueprint's own selector, and saves: the file read again, a clash told, each file written, each edited
  automation read back as running, else every file put back. Reversal (Change Log) goes through the same save.
- One is created or deleted in that same save (owner, 2027-01-02): a new one after the last of its blueprint, in the file most
  of them are in, named as they are; a deleted one leaves by its own lines only (`without`, `within`: text, so no comment
  moves) and the Change Log keeps them. The villa's system keeps a deleted automation's entity as "unavailable", `restored`:
  the desk's `rule_gone` closes its open alert.
- The page (`ui/static/automations.js`) asks by `requests_box` kind `automations`; the agent answers, and says each step
  (`<id>.step.json`). Nothing else may write: `read_guard.PAGE_TOOLS`, `McpClient(packages=True)`. A deleted automation's name, kept
  unavailable by the villa's system, is removed after the save (`_forget`).
- Verified on ha-mcp 8.5.0 and its component's code, on copies of the villa's two files: handing the `automation` part
  back unchanged leaves the file byte for byte as it was, comments included. ha-mcp's preview diff must show exactly the
  lines of this save, or nothing is written.
- ha-mcp's `ENABLE_STRICT_MANDATORY_BPS` is on by default and refuses every write without a key read by an AI: off here.
- A word YAML reads as something else is quoted when written (`on`, `10:00:00`).
- A blueprint's sentence, and which settings count in a mode, are in automations.js by the blueprint's file name; one
  with no sentence shows its description.
- A new one is made in steps (`automations_create.js`; owner, 2027-01-02): a purpose (`TYPES`: a blueprint and the mode
  that serves it), then only the settings its sentence names or its blueprint requires, the rest folded. A new blueprint
  used in the villa shows by its own name until it has a line in `TYPES`.
