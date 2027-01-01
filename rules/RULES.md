# Rules

The owner's standing product decisions. `CLAUDE.md` holds the commands, the branches and the hard safety rules.
Keep this file short: add a rule only when the owner states one, and remove rules that no longer apply.

## Working with the owner

- Approval means build it. Once a cause is found, fix and ship; ask only for a real choice between behaviours.
- Ship each fix as soon as it is ready. Do small, located fixes directly; use a sub-agent only for a real
  investigation, with the files already named.
- Asked whether something makes sense: first say whether it did what its settings say, with its timeline; a change
  of behaviour comes after, as an offer.
- The owner installs updates and checks the result with screenshots: say what to look at, on which screen.
- A change to how a screen looks is drawn once at phone width before its release, with the app's own styles and
  markup (`.scratch/ui-harness`, `shoot_static.py`), and looked at; a fault seen there is fixed before the release.
  One picture of a 2D screen (a card, a notice, a panel): never rounds, never the 3D view (owner, 2026-12-18:
  2.496.1055's notice came out too narrow and needed a second release).
- A message that needs the owner ends with "Your part:", numbered actions (what to tap, paste or answer); the details
  come before it (owner, 2026-11-20: "what do you need from me and what should i do now?"). A message answering
  several asks, or sent while work goes on, opens with "Doing now:" (one job) and "Done:", one line each, then
  "Your part:" (owner, 2026-12-17: "You are confusing me... What are you really doing now?").
- Before "Your part:" is written, each action the villa can show (a version installed, a model loaded, a setting) is
  read from the villa, never from a note: one already done is said as done (owner, 2026-12-23: "you should directly see
  it from the connection you have").
- A fact about a villa device (which door, which sensor, how it was opened) is read from the villa's system before it
  is said, and names the entity it came from.
- A size, a duration or a saving reaches the owner only measured, naming its measurement (a sensor, a timed log
  field such as nginx's `rt=`, a test run). A gap between two log lines is no duration, and nginx's byte count is the
  compressed size (owner, 2026-12-18: four numbers in one night corrected after he read them).
- Talk in the screen's words, in plain English: no file names, function names or version ids unless the owner needs
  them to decide. At most three questions at a time, each standing on its own: what he sees today, what would change,
  and the pick recommended, so "yes" takes it (owner, 2026-12-06: 13 "what do you mean?" in four days). A helper's
  words reach him only rewritten this way.
- Explain from what his own screen shows (Home Assistant's breadcrumb "Outdoor ▸ Parking Doorbell ▸ Door 1 relay",
  the card as drawn), never from stored fields he cannot see ("its area is empty"): the cause is said as "the VESTA UI
  does not do X that Home Assistant does", in at most three short sentences, before any detail (owner, 2026-12-18:
  "say this properly the first time", after three rewrites of one answer).
- Review pages: for each item, what the owner sees today, what he would see after, why in one sentence, the cost; code
  details in a folded box. The "after" is a screenshot of the change running in the picture test copy
  (`.scratch/ui-harness`), or a mock-up in the app's own styles at real size, never a diagram (owner, 2026-12-06: "I
  want the after picture with what you propose rather than high level sketches"). A page with pictures is published
  with the pictures as separate files, never packed inside one file (that one did not open on his device).
  Each "today" names its source: a log line, a real message or card, or a test that draws that screen as it is
  drawn now. A reviewer helper checks every "today" against its source before the page is published; an item it
  does not confirm is left off (owner, 2026-12-17: three of five items were wrong, one about a line no screen shows).
  The same helper checks each "after" against the code it would change (locks, the order and timing of sends): an
  item it cannot confirm reads "needs a design look first", never "Strong" (owner, 2026-12-18: "no difference on
  screen" was promised for an item that would have changed when alerts are sent).
- A sentence to the owner about what a screen does today is written after reading the code or the live system that
  does it, and says which: in the chat as on a review page (owner, 2026-12-25: "Tapping a scene yourself in VESTA: it
  switches on at once" was said unread; VESTA asks to confirm a scene, and he had to correct it before deciding).
- An audit or architecture review also reads the last 24 hours of the VESTA Agent's and the VESTA UI's logs: a
  warning or error repeated more than a few times an hour is a finding, whatever the code reading says (owner,
  2026-12-16: the Agent logged the VESTA UI refusing its saves every 18 s for hours, and no scan saw it). It also lists
  every limit a request meets on its way (nginx, the web library, the store, Home Assistant's own, each side's
  timeouts) and checks that they agree.
- Before a change ships, a reviewer sub-agent checks it against the owner's request, quoted word for word, following
  `rules/REVIEW.md`; a helper's brief quotes the same words.

## Words a person reads

- "Automation", never "rule", for the villa's automations.
- The app is "VESTA", seen on any screen (tablet, phone, computer): "in VESTA", never "the tablet" or "the VESTA UI"
  in text a person reads, nor when talking to the owner (owner, 2026-12-18: "How do you know there is a tablet?
  (actually, there are none)"); a line names the app once; a setting for one screen says "this device".
- A role, duration, window or threshold in text comes from its setting, never typed by hand.
- Durations are joined: "30s", "10min", "1h 30min".
- No long dash (" — "): use a colon, a comma or a new sentence.

## Design

- One mechanism per job, each list, value or text defined once; fix the shared piece, not the caller.
- No exception for one device or case: fix the logic for every device.
- A feature nobody can reach is removed with its code.
- Every limit (a size, a time, a count) is tested from both sides: just under it passes, just over it is refused. A
  limit a library sets by default counts as one of ours. Each layer in front lets through at least what the layer
  behind it accepts, so the answer comes from the limit we chose (owner, 2026-12-16: aiohttp's unseen 1 MiB refused
  the Facility record, its own limit 4 MB, for hours).
- Controls that do the same job look the same and are one definition, so one change shows everywhere. A UI scan lists
  the controls by job and compares them side by side on screen, never file by file.
- Telegram and the tablet alike: one alert is one card updated in place, with the same name ("#91-P2") and the same
  Status everywhere, every copy updated at every change.
- A repeated problem is one line with a count.
- One case is one card under one Inbox filter: rings and visits under Visits alone, never also under Notifications or
  Issues (owner, 2026-12-14: "so we never see double reports or faults or cards, for a single case").
- Every card has the same anatomy: the strip (icons, alert name, name, time), the state as its first line with its (?)
  and the next check in its pills, the words (what it says now, never the device's name again, never "What to do"),
  the photos, the Status folded (its history: VESTA's story, a record's step notes and last rename, owner 2026-12-08;
  no room and "To:" line first, owner 2026-12-18), the buttons. No room line and no who line: the room and who moved it
  are said in the (?) (owner, 2026-12-07). The strip's time is a pill; a ticket's reads "opened by …, on …", and its (?)
  says when the problem began if that is another moment (owner, 2026-12-30).
- Status colours come from one table; amber means "needs attention", and pulsing means "act now" (owner, 2026-11-15:
  the alarm purple merged into amber). The app's own errors are amber, like anything that needs attention; on,
  open and unlocked are green, off, closed and locked red, offline grey; a detector's Clear and the villa Empty green, Detected and Occupied red, for every device alike, and a
  sensor finding nothing wrong is green (owner, 2027-01-01).
- Works on iPhone and Android alike; controls that stop fitting wrap as a group, except the top and bottom bars: one
  row, slid left and right (owner, 2026-12-11), and a window's tabs and the Inbox's filters: one line, sharing it
  (owner, 2026-12-13).
- Charts have a Y axis with grid lines; values from a known set are picked, not typed; long lists are pages of ten.

## Decided: do not re-propose

- The baked model's look is accepted (no environment/HDRI work); KTX2 textures are closed.
- Nothing on the map overlaps; badges group only when they touch; badges behind a wall hide while walking.
- Sun and moon follow the real clock. In the overview they belong to the villa's model, as on an
  architect's sun path: just outside the garden on their true compass side, drawn lower than in reality, with
  no ring, north mark or line; they move with the villa and are never held at the screen's edge. Walking shows the real sky
  (owner, 2026-12-25, after a sky at infinity slid from the gate to the pool as he turned). The ~1.2s freeze is not ours. Telegram calling the door intercom: declined.
- Asleep devices are one list, in the Kiosk's Advanced Settings. The bake pipeline's job table is the owner's.
- Automation descriptions are one or two sentences; history goes in the blueprints' HISTORY.md.
- One device may have several badges: a badge per entity the owner named in the GLB, one device (one card, one window
  with its readings' graph together) per device the owner merged. Map badges and device counts are not to be unified
  (owner, 2026-12-06).

## The villa's system

- Work through the MCP tools only. Save blueprints and change automations directly (read the villa's copy first, read
  it back after); package files and HISTORY.md go to the owner to paste.
- Helpers are defined in package files, never created in the UI.
- Before removing an automation, search its id across the villa's automations and take it out of every list naming it
  (a guarded list kept a deleted one, and every restart alerted, 2026-11-09).
- Say what a reload resets before doing one (a template reload restarts every template's "last changed").
- A villa message reporting a problem hands it to VESTA in the same run (`vesta_critical_event`).

## VESTA Agent

- Whatever a skill can define (wording, thresholds, routes) lives in the skill, not the engine.
- Never in the critical path: alerts reach Telegram and the tablet without the Agent or the Kiosk app.
- Migrate what the Agent wrote when a stored format changes.
