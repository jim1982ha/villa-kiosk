## 0.12.643

- **The page behind an open window no longer scrolls.** Every window of VESTA Agent, on a phone and on a computer.
- **Create Automation › Edit All Settings now ends with "Save Automation".** One press saves it, without a review first.
  "Review Changes" stays when several changes wait, or when a required field is missing.
- **Deleting an automation is quick again**, and its name should no longer stay listed as "unavailable".

## 0.12.642

- **A deleted automation no longer stays listed as "unavailable".** The villa's system can be busy restarting its
  automations just after the deletion; it is now asked again until its name is removed.

## 0.12.641

- **The save window stays open with its result.** After creating, editing or deleting an automation, it shows each step, whether
  it succeeded, and what failed and why. It closes only with its button.

## 0.12.640

- **Create Automation: "Next" is active as soon as the required fields are filled in.** Before, a typed text counted only after
  leaving the field. The same applies to every field typed in on the Automations page: the sentence and the save bar follow
  each letter.
- **The name of a new automation can be typed freely.** "Test page" is saved as `test_page`, and the page shows it while typing.
- **Delete Automation removes the automation completely.** Before, the villa's system kept its name as "unavailable".
- A value typed by halves is never kept, and one press on "Review Changes" is enough right after typing.

## 0.12.639

- **Lists in the Create Automation window are displayed correctly:** the tick boxes are beside the device names again. The
  switches of that window and of the Offline Test window are corrected too.
- **Create Automation:** "Default Values" is open in every step, and the step numbers are centred in their circles.
- **Each value in the sentence of a new automation carries the number of the step where it is set.** Press a value of a step
  already reached to go there.
- An open device list no longer moves when the page changes under it.

## 0.12.638

- **Create Automation is now a guided workflow:** choose the purpose (Alert, Energy Report or System Check, then the use), the
  devices, the conditions and the notification, then confirm the name. Each step asks only for what applies. The sentence of
  the automation completes itself as you go, and the last 24 hours show when a limit would have triggered.
- It warns when a device is already monitored by another automation with the same purpose. "Copy Settings From" no longer copies
  the devices and sensors.
- **A report page that VESTA refuses gives the true reason on the fault:** its size, a full storage, or VESTA's own words.

## 0.12.637

- **Create Automation, on the Automations page:** choose a blueprint and a name, and start from the default values or from the
  settings of another automation. It is active once saved.
- **Delete Automation, at the bottom of each automation:** it stops at once, and its open alert closes within a few minutes.
  Both can be reversed in Overview › Change Log.
- **A save is blocked while a required field is empty,** also when you change the mode of an existing automation: without its
  "Undesired States", for example, it would never send an alert.

## 0.12.636

- **The Automations page shows only the settings that apply.** Change a mode (State, Number, Sun...) or a switch (Live Photo,
  Prevent Operation Outside Schedule) and its own settings replace the others, in their section. Before, one never filled in
  stood under "Default Values", such as "Undesired States".
- **"Retune" counts only the alerts nobody answered, for each device.** Before, it counted every alert, and added up all the
  devices of an automation.
- **A reopened task counts only the days it was really open** in the monthly report.
- **The same fault is no longer created twice** when VESTA's reply is lost on the way.

## 0.12.635

- **Priority and Alert Title stand at one place on the Automations page:** first under "Notification", at the top right, for
  every automation that has them. Some showed them lower, under "Default Values", while nobody had changed them.
- **The "Per blueprint" table always has its Priority column** for a blueprint with a priority: the channel test had none.

## 0.12.634

- **Shorter headers on every message.** An alert's title says its number and its state only: "#419-P1, New". Its last line
  names who received it, "New alert (Owner and FM)", and only when it is shared with another role than the chat's.
  Reports and approval requests follow the same rule.
- **The person who answered is named "by Jm",** no longer "(Jm)".
- **"Not a problem" closes the current alert, and nothing more.** When an automation never says that its problem is over
  (low battery, a pump not run, a device offline), its next check or event is a new alert with a new number. A restart
  of the villa's system, or saving an automation, is not a check. Leaks, doors, smoke and power stay quiet until they are
  over, as before.
- **The Automations page says the title and the priority** of the channel test, the coverage gaps report, the critical
  automation check and the two energy messages.

## 0.12.633

- **The sentence that describes an automation uses the full width of its card.** On the Automations page it broke onto a
  second line with room to spare. It now does so only when the card is full.
- **Every graph of the Automations page shows its values on the left,** in round figures with their unit.
- **The "Comparison" tab is now called "Per blueprint".**
- **An alert no longer stays open when its problem ended during a restart of VESTA Agent.** If a door was locked while
  VESTA Agent was restarting, the villa's all-clear could be missed and the alert stayed open. Such an alert is now
  closed when VESTA Agent is back.
- **An alert already over is no longer left open after a restart.** When the problem ended while VESTA Agent was still
  reading what it had missed, the alert was opened afterwards and nothing closed it. It is now closed right away.
- **A message about an alert you closed with "Not a problem" no longer stays in a chat as "New alert".** If you had
  deleted the alert's message in a chat, the next message from the villa's system stayed there without a number. It now
  becomes the alert's message: struck, with "Not a problem" and "Still there".
- **A restart of the villa's system is a new alert, even after "Not a problem" on the one before.** It has its own
  number, and its message stays in every chat. Before, its message was deleted from a chat as a repeat.

## 0.12.632

- **Everything listed under 0.12.631 below reaches the villa with this version.** 0.12.631 was stopped by a release check
  and never offered.
- **Only the Automations page can write a package file**, and only its automations: each release now checks this on the
  built app. The assistant, its skills and its scheduled jobs are refused it.

## 0.12.631

- **New "Automations" page in VESTA Agent.** It lists the automations kept in the villa's package files, with the settings
  of each one's blueprint. Change a delay, a limit, a device or a description, press Save, and VESTA Agent writes the
  package file, has the villa check it, and restores the previous version if the villa refuses it. Blueprints are never
  changed from this page. A setting shared by several automations is shown in a red frame and is edited in the blueprint.
- **Every save is listed in the Change Log**, where it can be reversed.
- **All pages of VESTA Agent use the same formal wording:** short labels, one name for each thing. The Telegram alerts
  keep their wording.
- **One message when the villa restarts, not two.** VESTA Agent was still reconnecting when the villa sent its alert, so it
  sent its own as well, and "Not a problem" closed only one of them. It now takes over the message already sent.

## 0.12.630

- **"Not a problem" now stays silent when its automation is saved or the villa's system restarts.** A door left unlocked on
  purpose rang again after each save. It now stays silent until the door is locked again.
- **It still rings when it matters:** the door is locked, then left unlocked again; the alert gets worse; or VESTA Agent
  has been stopped for more than 35min when the automation restarts.
- **The daily and weekly reminders of such an alert** (low battery, pump not run) still come, without a sound.

## 0.12.629

- **An alert still open is not sent again when its automation is saved or reloaded.** Your two open doors were sent three
  times on 1 January, twice without a sound. VESTA Agent now understands an automation that says "already sent": it keeps
  the one message as it is. This takes effect once the villa's blueprints are updated too.
- **It is still sent, and rings, when it matters:** VESTA Agent stopped for more than 35min, a higher priority, or a problem
  that ended and came back.

## 0.12.628

- **"Not a problem" no longer hides an alert that gets worse.** Its card opens again as soon as its priority rises, with
  its buttons and "Now P1" (or "Now P2"), and it rings once: a P1 for you and the Facility Manager, a P2 for the Facility
  Manager. If the priority stays the same, the card stays closed as before.
- **An alert that comes back with another priority shows the new one.** Its card kept the priority it had when it closed.

## 0.12.627

- **The weekly report counts a Sunday evening alert in its own week.** A visit late on Sunday was missing from that
  week, which could read "All quiet".
- **"Still open" counts every alert still open, not only this week's.** An alert open since an earlier week was missing.
  The Monday message now says: "0 alert(s) this week, 0 critical; 1 still open in all".

## 0.12.626

- **The pumps' running hours are checked again every night when their schedules are written in package files.** VESTA
  Agent did not see those schedules: Knowledge › Devices said "No schedule linked to it" for each pump, and the check was
  off.
- **An alert reopened in VESTA after "Not a problem" rings again when its problem comes back.** Once it was closed, the
  same problem back within 35min came without a sound.
- **An alert on hold no longer rings each time its automation repeats it.** It rings at its start; VESTA asks the Facility
  Manager by itself when its time comes. It still rings at once if it becomes a P1.

## 0.12.625

- **VESTA Agent now reads the villa's settings that are written in its package files**, not only those made on screen.
  "VESTA reminder after" and the electricity price are two of them: changing one there now reaches the Agent, within ten
  minutes, and the Limits tab shows the villa's value.
- **Energy reports can show costs** when the electricity price is written in a package file.

## 0.12.624

- **The Facility Manager gets no reminder any more.** An alert rings them once, when it starts. A P2 with no answer
  still reaches you once after 45min, and "Need help" still reaches you at once. A villa that wants a reminder sets
  "VESTA reminder after" to a number of minutes; 0 means never.

## 0.12.623

- **An alert already open no longer rings again every few hours after its automation was restarted.** VESTA told the
  restarted automation to stay quiet once, then no more, so it started ringing again (#403, at 20:52 and 22:52). VESTA
  now keeps it quiet for as long as the alert is open, also when someone took it with Open Ticket.

## 0.12.622

- **A P1 alert is never escalated any more: you have it from the start.** The Facility Manager still gets one reminder
  after 15min. A P2 still reaches you after 45min without an answer. "Need help" still reaches you at once, and so does
  an alert Telegram could not deliver to the Facility Manager.
- **An open alert whose automation is saved at a higher priority rings at once** for everyone that priority reaches.
- **An alert already open no longer rings again because its automation was restarted** (a restart, or a saved
  change) or because its daily or weekly check ran again: the message comes without a sound. It still rings for another
  device, a higher priority, a problem that ended and came back, or when VESTA Agent has been
  stopped for more than 35min. This part needs the villa's
  updated blueprints and package file.

## 0.12.621

- A closed alert is now struck through from its title to its bottom line, so a glance at Telegram tells it is over. The
  same goes for a doorbell message once it is over. An alert only "(cleared)", still watched in case it comes back, is
  not struck. Alerts closed before this version keep their look.

## 0.12.620

- **Every button of an alert on Telegram is an icon, all on one line**: ✅ Done, 👌 Not a problem, 🎫 Open Ticket, 🆘 Need help, 📷 All photos. While VESTA asks about the siren, the owner's copy also ends with 🔕 No siren and 🚨 Sound siren. As before, one press on 🚨 by the owner sounds the siren.
- Alerts already open get these buttons when VESTA Agent starts, without a sound and without a new message.

## 0.12.619

- **"All photos" is now the icon 📷, on the same line as the other buttons** of an alert on Telegram: ✅ 👌 🎫 🆘 📷. It sends every photo, as before.
- **Alerts already open get the new buttons too.** When VESTA Agent starts, it redraws the buttons of every open alert on Telegram, without a sound and without a new message.

## 0.12.618

- **An alert that has reached the owner no longer rings on a timer.** The hourly ring of an unanswered P1 is gone. The alert stays open on its card, with its buttons.
- The reminder after 15 minutes goes to the Facility Manager only. The owner, who already has a P1 from the start, is no longer reminded.
- With no answer after 45 minutes, the owner is called once, as before. After that, an alert rings only for something new: it gets worse, it comes back after it was over or answered, or somebody presses Need help.

## 0.12.617

- An alert that comes during maintenance mode is no longer lost: when the mode is switched off, it is sent if the problem is still there, and never if it is over.
- An alert somebody took with Open Ticket rings once more if it becomes P1. It stays with the person who took it, and nobody is reminded.
- If VESTA Agent stops while it handles an alert, it finishes that alert at its next start, before anything newer about the same problem.
- If VESTA Agent stops for good, the villa's own repeats start again by themselves. This also needs the new version of the CRITICAL Condition blueprint. "Not a problem" stays silent until the problem is over.
- VESTA Agent writes much less to the villa's disk: its largest file is saved every 30 minutes instead of every 5.
- The escalation line of an alert is shorter: "⚙️ FM alerted at 17:00, Escalation sent at 17:49". The same on Telegram and on the tablet.
- On Telegram, an alert's buttons are icons on one line, never cut: ✅ Done, 👌 Not a problem, 🎫 Open Ticket, 🆘 Need help. The tablet keeps the words.
- An alert whose first line says how long it lasted ("Entrance unlocked for 10min: lock it") keeps one name in the Cockpit and the reports.

## 0.12.616

- **Your critical devices are read again, really this time.** 0.12.615 said so, but its request was refused: the Agent's own link to the villa's system did not offer what it asked for. Until you install this, the Agent keeps the last list it knew. The same goes for every automation kept in a package file: the Agent can read what it watches and does.

## 0.12.615

- **A P1 nobody answers keeps ringing.** The call to the owner after 45 minutes now rings, also when the owner already has the alert. A P1 then rings again every hour, for the owner and the Facility Manager, until someone presses a button or the problem ends. A P2 stops after the call to the owner.
- **One cause, one alert.** When a restart of the villa's system leaves scheduled equipment stopped, such as a pump, it is listed on the restart's alert. If it is still stopped an hour later, or once the restart's alert is closed, it gets its own alert. A P1 always has its own.
- **A repeated alert whose reading moved a lot updates its card, without a sound.** From a fifth higher or lower than what the card shows, for example 6300 W to 9400 W. It is a setting.
- **Your critical devices are read again.** The Agent had stopped reading that list, and kept the last one it knew, since its automation moved to a package file.
- **An automation's name no longer shows "[package]".**
- **A P2 that becomes a P1 rings**, and its reminders start again.
- **A P1 that goes off and on is still reminded and passed to the owner.** Until now each return put the reminder off again.
- After a lost connection to the villa's system, the Agent tries again within seconds, even after several cuts.
- When you install this, a P1 still open with no answer rings within a few minutes. Press Done or "Not a problem" on it first if it is settled.

## 0.12.614

- **An alert's title says one thing: where it stands.** `(new)`, `(escalation)`, `(cleared)` or `(closed)`, always last: "#12-P1, Owner (new)". "(watch)" is now "(cleared)".
- **No more "(to: …)" at the bottom of a Telegram message.** The title already says who gets it. The VESTA Kiosk's card still shows it.
- **A device that goes off, answers and goes off again no longer fills the chat.** Its card stays as it is, with no "Still there: 20 times", and the villa's repeated message is removed. A new device, new words or another priority still updates the card. The villa's own message may still ring before it is removed, and a higher or lower reading alone does not change the card.
- **An alert sent while the VESTA Agent was not connected is no longer lost.** After a restart of the villa's system or a lost connection, the Agent looks for what it missed, and asks again for about 20 minutes if the villa's system is not ready.
- **The end of a water leak goes on the leak's own card**, even when the villa's system restarted in between.
- The restart message no longer reads "restarted., FM".

## 0.12.613

- **An escalated alert keeps "Owner (escalation)" in the owner's chat until it closes.** When the problem cleared, its title there changed to "FM (watch)" for the length of the watch, as if the message had been meant for the Facility Manager. The Facility Manager's own chat still says "FM". Who receives each alert does not change.

## 0.12.612

- **A change to who gets the messages is followed within seconds.** When you add or remove someone in the VESTA Kiosk (Settings › Messages › Who gets the messages) and save, the VESTA Agent follows at once: its messages, its buttons and its People card. Before, someone you removed could still get its messages and use its buttons for up to 5 minutes.
- While the villa's system restarts, the lists are no longer read as empty.

## 0.12.611

- **Highlighted rows follow the shape of what holds them.** The corners of a row in a drop-down list or in the device picker now run parallel to the list's own. In a table, the row under the mouse is rounded and no longer stops right at its words.
- A long list's scrollbar no longer shows a square corner over the list's round one.

## 0.12.610

- **The VESTA Agent's page is easier to read.** The pale grey words (table headings, notes, the version) and the coloured ones in pills are darker on the light theme and lighter on the dark one.
- **On a phone or a tablet, words are larger and everything is easier to press.** Small words are 14px, the rest and every field 16px. Buttons, fields and switches answer to a finger's 48px, even where they are drawn smaller; each (i) is easier to press too. A computer keeps its sizes.
- **Fewer lines.** Rows and sections are set apart by space instead of a line; with a mouse, the row you are on is tinted.
- The page now follows your device's settings for less motion, more contrast and less transparency.

## 0.12.609

- Nothing more changes. The version just below was not published: one of its release checks failed. This one carries the same change.

## 0.12.608

- Nothing changes in what the VESTA Agent does or says. This version measures, so the next one can use less memory and less work:
  - once an hour, its log says how much memory each of its parts holds, and how much was written to disk;
  - each check says in the log how long its reads of the villa's system took, by kind, and what it saved whole.
- A script that fails now says its own reason; the list of what it had read could take its place.

## 0.12.607

- **A device you removed is no longer looked for.** Once you close its "missing from the villa's system" fault, the VESTA Agent stops asking the villa's system about it, by day and by night. Before, it asked for each one every five minutes, and each time wrote a warning in its log.
- If you put the device back, it is watched again once the Agent next reads the villa's list of devices. A device your critical devices Automation still names is still looked for, until you take it out of that Automation.

## 0.12.606

- **"Activity while the villa is empty": the alert's title now says who opened which door, and when.** With a card: "Alice opened the Garden door today at 09:17, while the villa was empty". With no card: "Someone opened the Front door today at 09:24, while the villa was empty". Before, a lock opened after the gate took the title and the card holder's name was gone once the alert closed.
- A card is only said to have opened its own door: a lock opened after it stays a line of the alert's story. Someone who comes later is never named for an opening nobody is known to have made. A lock opened from the app names who did it.
- In the reports, the same person at the same door is still one row with its count, though the title now says a time.
- While the villa only waits for indoor quiet, the title says so instead of "empty". An alert with movement only keeps its title.

## 0.12.605

- **Rules page: "Owner approval required" now comes first** in the list of "Who decides", before "Owner or Facility Manager approval required". The order alone changes.

## 0.12.604

- Nothing changes in what the VESTA Agent does or says. This version only changes how its releases are checked, after the retrospective of 25 December:
  - a test run on the developer's computer is stopped after 20min, as on GitHub (a frozen test once held a helper for 5h);
  - a release is refused until the tests of the changed files have passed on those very files (0.12.599 went out after a red run and GitHub refused it);
  - the tests picked for a change now include those of the files that use the changed one;
  - a release is refused when a workflow file cannot be read (VESTA 2.496.1106 was pushed with one, and its build never started).

## 0.12.603

- **Rules page: the four choices of "Who decides" in your words.**
  - "Owner or Facility Manager approval required"
  - "Owner approval required"
  - "Owner or Facility Manager approval required (Selected devices only)"
  - "At once, no approval required"
- What each choice does is unchanged.

## 0.12.602

- **Rules page: "To fix in this file" follows your save.** You changed the line it named and saved, and the red box was still there until a reload. It is now redrawn after each save from the file as saved.
- **Two choices of "Who decides" are reworded.** "No approval when someone on the villa's lists asks" is now **"At once, no approval required"**. "Only the devices chosen beside it, then approval" is now **"Approval required for selected devices (others refused)"**: the AI asks for approval for the devices you select on that line. Any other device of that kind it will not act on at all, and no approval request is sent for it. What each choice does is unchanged.

## 0.12.601

- **Four changes you approved after the security audit.** They concern the AI, so nothing changes while the Agent runs without a working AI key.
- **The AI never acts at once on a lock, a cover, the alarm, a switch, a script, a scene or a button.** A rule that says "No approval when someone on the villa's lists asks" for one of these is no longer accepted: the AI sends an approval request instead, and the owner or the facility manager approves. Lights, fans, TVs and speakers keep the rule you gave them. If your Rules hold such a line, the Rules page names it; you can still save everything else. Tapping a device yourself in VESTA is unchanged.
- **On a new install, the Facility Manager's AI cannot read automations or cameras** until you switch those two on in Rules, Tools by role. A villa whose Rules already say on or off keeps its choice.
- **You are told once when someone reaches a limit**: "Wayan (Facility Manager) has had 60 AI answers in 1h, the most one person may get. The next one is free in 12min." One message per limit and per period, in your chats, not at every refused message.
- Under the hood: a release is refused when a tracked file holds one of the villa's own words.

## 0.12.600

- This version brings the round-time checks described under 0.12.599, which never reached the store: two of its own tests still drove the old clock and stopped the build. The tests are corrected; the code is the same.

## 0.12.599

- **The checks that repeat now run at round times, whenever the VESTA Agent started.** The five-minute check runs at 09:40, 09:45, 09:50, no longer at 09:38, 09:43, 09:48 after a start at 09:38. Set to 15 minutes in Limits it runs at :00, :15, :30 and :45; set to 1h, on the hour. Easier to follow in the log and in Overview.
- The Agent still makes one check right at its start, so nothing waits after an update. VESTA's "Next check" then shows the next round time.
- The same rule for the Agent's other repeating looks: VESTA's faults and the lists of who gets the messages (every 5min), Ask VESTA's links and VESTA's refusals (every 1min), VESTA's public address (every 5min), the copies owed to the tablet, and the "connection up" record.
- Left as they are: the heartbeat to VESTA, whose rhythm VESTA sets, and the siren's own 5s check.

## 0.12.598

- **Tidying inside the VESTA Agent, after an architecture review.** Who a message is for is now worked out once and handed whole to the AI's tools, and the record of an AI run is written in one place instead of four.
- Nothing changes in what the Agent does or says: the old and the new code were run side by side on 820 cases of "may this action run at once?" and 64 run records, and gave the same result each time.

## 0.12.597

- **A second pass over the security release**, after a review of its code.
- **Once the AI has read outside text in a conversation, it keeps asking.** After it read a log, a script's result, a camera or the web, an action it would run at once arrives as a request with buttons, also in the later messages of that conversation. Before, a Continue forgot it. The siren is unchanged: only a person's own press sounds it.
- **A skill's script leaves less behind.** The programs it started are stopped with it, its answer no longer waits for them, and a link it left in its folder is removed before the Agent reads there. A voice skill's sound file must be in the skill's own folder, where the starter skill already writes it.
- **More codes are masked in an answer** (lists of codes, names such as "codes" or "pin_code"), with technical codes such as an error code left readable.
- **The answers limit can no longer be passed by two messages arriving at once**, and a Continue that leads nowhere gives its place back.
- When a report on a schedule was refused because it wrote to someone its job does not name, its last line in the Overview now says so, instead of "sent nothing".
- Nothing else changes in what the Agent does or says.

## 0.12.596

- **Security release, after the audit of 2026-12-25.**
- **A report on a schedule gets only the tools its skill lists**, because nobody asked for it and so no role decides (owner, 2026-12-25). A report a person asks for keeps that person's tools, as before. A scheduled report writes only to the people its job names, at most 4 messages a run. The Monday report still writes its three lines to the owner. If you edited a skill, the Skills tab says when it lists no tool or when a message was not sent.
- **An action the AI runs at once needs the person's own words.** After a Continue, a photo, a web search or anything else it read, the action becomes a request with buttons. An Approve request a report raised by itself says: "No person asked for this." The siren is unchanged: only a person's own press sounds it.
- **What the AI reads is marked as data, never as instructions**: answers from the villa's system, chat history, and the words of anyone but the owner.
- **A Guest's AI sees less.** It can no longer read the logbook, the villa's overview or a skill's guide, and an answer that cannot be checked against what a Guest may see is withheld. Free templates are for the owner only. Door, alarm and lock codes are masked in every answer.
- **A skill's script no longer runs as the Agent.** It runs as a separate user that cannot read the Agent's keys, and it can only read the villa's system, never act on it. **An imported skill that brings its own scripts arrives switched off**, with a note saying why; switch it on in Skills if you trust where it came from. Skills already installed stay on.
- **New limits, with their defaults:** 60 AI answers per person and 120 per chat in 1h, 20 approval requests per person and 40 per chat in 1h, 20 USD of AI a day. Over a limit the Agent says so and waits.
- A group member who is not in the people list is shown as "Anna (Staff, not listed)". "All photos" in a private chat now checks who asks. A villa script runs from a visit only when the visit package defines it.
- Under the hood: the web and picture libraries are updated (photos: JPEG and PNG only), every library is installed with a checked fingerprint, base images no longer change by themselves, and a commit holding villa files or keys is refused. The first download of this version is a full one.

## 0.12.595

- **A close made by a person is kept as what happened, not as a sentence.** When you press Done, Not a problem or No action needed, the Agent now keeps which button you pressed, where you pressed it and who you are. It writes the words only when the close is shown: in the reports, in the "still there after the close" message, in the night check and in the close note on the Cockpit card. Closes saved before this version are turned into the same form once, when the Agent first starts. Nothing changes on screen today. The next time a place gets a new name, older closes will follow it. The bottom line of a Telegram card still works as before.

## 0.12.594

- **The VESTA Agent no longer fetches every ticket every 5 minutes.** It asked VESTA for the whole Facility record each time (about 860 KB with 484 tickets) and worked every fault out again. It now asks "has it changed?" and gets a few bytes back when it has not. On a test record of that size one check went from 96 ms to about 21 to 28 ms. Nothing changes in what the Agent does or says.

## 0.12.593

- **The VESTA Agent uses less memory.** On a test copy started the way the villa starts it, it holds 198 MB instead of 254 MB one minute after its start.
- **No more jumps without a key.** With a key Anthropic refuses, a question, a translation or a report used to hold about 180 MB more for about three minutes before giving up. It now gives the same answer at once.
- **It starts faster after an update:** its page answers after about 2 seconds instead of 5 on the test copy.
- Nothing changes in what the Agent does or says.

## 0.12.592

- **You are told when the VESTA Agent is slow.** When it keeps standing still for 10 seconds or more during half an hour,
  the owner gets one Telegram message, and one more when it runs normally again. Until now only its log said so.
- Its limits (10 seconds, 30 minutes, 15 quiet minutes) are listed with the Agent's other limits.

## 0.12.591

- **A closed visit leaves only its one message.** When the villa's system sent "No answer after 15min. … Was this visit expected?" or its own photos under a visit, they stayed in the chat if nothing moved afterwards. The VESTA Agent now removes them when the visit closes: by itself, or with Done or "Not a problem". Messages left under visits closed before this version stay; you can delete them by hand.

## 0.12.590

- **The VESTA Agent no longer stands still every 5 minutes.** At each 5-minute check it read all its skill files again for every fault it keeps, and did nothing else meanwhile: about 17s in the villa's log. It now reads them once. An update or a press that fell in that moment no longer waits for it. The words and the schedule of messages are unchanged.
- **Less written to disk.** Nothing is saved when nothing changed, and the night check saves each device's figures together.

## 0.12.589

- An alert about a device you turned off on purpose in Home Assistant now closes "✅ Cleared on …: device turned off, not watched." It used to say "device gone".
- An alert about a door or sensor that was renamed, and that no automation uses any more, now closes "device gone, nothing uses it". Before, it said "does not answer" for ever.
- The Cockpit's note on a closed alert now uses the same words as the Telegram message, for example "Cleared: device gone, nothing uses it." or "Cleared: no further signal for 30min.".

## 0.12.588

- An alert about a device that was renamed or removed, and that nothing uses any more, now closes "Cleared on …: device gone, nothing uses it." instead of "back to normal".

## 0.12.587

- An alert about a device that was renamed or removed, and that no automation or script uses any more, now stays
  closed after Done (it closes by itself too). Before, #265 "Siren alarm switch is missing" came back "Still there"
  after every Done, because the old switch name could never come back.

## 0.12.586

- **"in VESTA" instead of "at the tablet" or "in the VESTA UI".** A press or a question made in the VESTA app now reads, for example, "Not a problem at 00:34 (Owner in VESTA)" or "Not a problem in VESTA (Owner)", naming the app once per line, in every language the VESTA Agent writes (French "Pas un problème dans VESTA (Propriétaire)"). Older lines are rewritten the same way when they are shown again, in their own language. "Guest" is now translated too.

## 0.12.585

- **No on-site advice in the weekly report.** Under each problem in the facility manager's "Do this week", the line saying what to check or do on site is gone; the reading and the question to ask stay. The night check no longer writes that advice either. The monthly report, the daily digest and your Monday message never showed it and look the same.

## 0.12.584

- **A press is answered at once.** When you press Done, Not a problem or Need help on an alert, Telegram and the Cockpit card change within seconds, even while the alert's earlier steps are still being saved in the VESTA UI. Before, the press waited behind them: on 18 December, #333's card closed 77 seconds after the press. It still never opens a second alert, and an alert closed before its fault existed gets its fault, already closed.
- **Fewer reads of the facility record.** An alert's opening step reads it twice instead of five times or more.
- **Slow steps say why in the log.** A step taking more than 5 seconds is logged with where its time went, and a slow answer from the VESTA UI, Home Assistant or Telegram is named with its time.
- **No more "What to do: …" line** in the alert cards on Telegram, in the faults in the Cockpit, or in the night check's message. Open faults that had one lose it at the next check; a note a person wrote is kept.
- **Smaller facility record.** At its first start, the VESTA Agent folds the old runs of its own title changes, which no card shows (about a quarter of the record). Every card reads the same; the old faults it touched show today's date as their last change.

## 0.12.583

- Nothing changes on screen. A device's "missing" fault now ends by the same shared rules the night check and the 5-minute check use for every other fault (back in the villa's system, turned off, or closed by a person), with the same closing words as before. So a future change to how it ends cannot reach only one of the two checks.

## 0.12.582

- An alert's fault in the Cockpit now keeps its Telegram lines the way the alert's own story does: the first line, "… N earlier notices", then the latest ones. Before, it kept every line forever, so one long alert could make the Facility record too big to save. One setting decides it for every copy: "Lines of an alert's story kept" (20). People's own steps, title changes and closes are always kept.

## 0.12.581

- A button press or the 5-minute check during a visit step now waits for that step to finish. Before, both could
  act on the alert at the same moment and open a second alert for the same visit.
- When the VESTA UI is slow at the start of an alert, the alert's card in the VESTA UI is still brought up to date as
  soon as it can be. Before, that update was cut off after 10s and the card kept its old state until the next pass.
- The same applies to every skill: the 5-minute device check waits while the night check runs (under a minute last
  night), so the two never change the same fault at once.

## 0.12.579

- A "Retune …: it fires too often" fault names its automation again. The VESTA Agent's look-up of those names failed every 5 minutes when one of them no longer existed in Home Assistant; now a missing one is simply left out, and a device Home Assistant cannot read still counts as unread.

## 0.12.578

- When the VESTA UI refuses every save of the VESTA Agent for 30 minutes (it does not answer, refuses the Agent's key, reports an error, or the record is too large), the owner gets one Telegram message saying why, and one more when the saves work again. One fault refused on its own is not reported this way.
- The VESTA Agent's log is no longer flooded by its Home Assistant link's routine lines (each successful request and each message copied to the Agent): failed requests, warnings and errors stay, so a day of the log can be read.

## 0.12.577

- A fault whose title keeps changing (a count that climbs, "dropped and reconnected 123 times") now shows one line in its history, from the first title to the latest, instead of one line per change. One fault had 373 such lines, which helped fill the facility record. A line from a person in between still starts a new one.

## 0.12.576

- One visit, one alert: when the villa sends two steps of the same visit at the same moment (a door unlocked then locked again a few seconds later), they now add up in one alert. Before, each could open its own alert, and the second one appeared only in the VESTA UI, with no Telegram message.
- When the VESTA UI refuses the Agent's saves because the facility record is full, the Agent's log now says what is filling it, at most once an hour.

## 0.12.575

- **A gate opened with a card names who came in, in the alert's title.** "Card4 entered the villa while it is empty" (or "... while it waits for indoor quiet"), on the Telegram card and the VESTA UI card, and it stays there after the alert closes. A door opened without a card keeps the title it had. When the VESTA Agent is not running, the villa's own alert keeps its usual title.

## 0.12.574

- "Activity while the villa is empty": when the parking gate is opened with a card, the alert's story now says who came in, for example "Card6 entered the villa at 18:21" (the name given to the card in the doorbell's Users), one line per card holder, in each chat's language. Other doors and gates read as before.

## 0.12.573

- The pop-up after a button press, and the line it leaves on the message, now follow each chat's language (the same ten languages as the card's Status): Done, Not a problem, approvals, Continue, fault and command offers, photos and report buttons. A language without one reads it whole in English. A refused or expired siren request reads one line in the chat's language, never half French, half English. One case, one answer: "Already answered." replaces "Already decided" and "Already continued", and a press on an alert already closed answers so and takes the buttons off that message. The VESTA UI's own pop-ups stay English, as the VESTA UI has one language.
- Times in a card's Status follow one rule, past midnight too: the time alone on the alert's day, "on 14/12 at 00:05" on another day (in French "le 14/12 à 00:05"). The siren line, "Someone is inside", the lock lines and "came home at" now follow it. The English siren line reads "Siren offered to the Owner at 18:35".

## 0.12.572

- When an alert's message to a chat does not go out because of a Telegram hiccup, it is now sent again at the next housekeeping (every 30s, for up to 2 hours), as the alert stands then, ringing if its step rang. Before, only changes were sent again, and that chat got no card until the next step that rang. An approval or siren request whose message is still owed waits for it instead of saying it could not be delivered; the siren still always needs a person's press. A message someone deleted is marked gone at once, so a visit's new photo no longer tries it again. A message Telegram refuses as written is no longer retried for 2 hours.

## 0.12.571

- Nothing changes in Telegram or the VESTA UI, except two things an update or restart could cut half way and no longer can: the VESTA UI card's latest change (it is sent again at the next start, so a closed alert never stays shown as open), and a visit's choice of photo (a step never loses its photo). All the Agent's background work is now finished, or kept to do later, in one place before it stops.

## 0.12.570

- Nothing changes in Telegram or the VESTA UI. Each alert now keeps one Status story, and the VESTA UI card, the device's fault and each chat's bottom line are all drawn from it, so the card no longer depends on which chat's message was updated last. The separate lists each chat used to keep, unseen since 7 Dec, are gone; older alerts still open keep showing as before.

## 0.12.569

- Once VESTA is chasing an alert, the villa's automation is told to stop repeating it whatever made it so. Before, an alert that was waiting for people to be in and then became a normal alert, or one raised back to a chase, got one more repeat from the automation.

## 0.12.568

- Behind the scenes: what each message from the villa means for an alert (new, back, still lasting, ended, ended after a close) is now decided in one place. Nothing changes in Telegram or the VESTA UI.

## 0.12.567

- After someone has closed an alert, whatever the villa sends about it later (its all-clear, its automation giving up, or the problem repeating) no longer arrives as a new message. The card stays where it is and adds one quiet line after the close, for example "Not a problem at 15:11 (Luc). The automation stopped watching it at 15:34.", and the villa's own message is removed.
- With Telegram off, the VESTA UI card now shows every change: "Ticket opened", the watch's "Closed on …" line, and the note after a press that could not be done. Its buttons now work instead of answering "Unknown button."

## 0.12.566

- Whether an alert step rings a phone is decided in one place: the same rule for Telegram, the VESTA UI card, a photo card and the siren question (nothing changes on your phone). A red mark's picture named by the villa's clock (2026-12-13_10-03-36.jpg) is still replaced by the visit's photo of the same moment, so it is stored once.

## 0.12.565

- A moment a visit photographed is stored once: the photo VESTA keeps of a camera during a visit takes the place of that camera's red-mark picture of the same moment (the one a tap on the camera's bar shows), the same file under both names, so the media folder never holds the same detection twice.

## 0.12.564

- Once VESTA is chasing an alert, the villa no longer sends a new, ringing "New alert" message every repeat interval: VESTA's reminder and escalation do the chasing, on the same message. The end of the problem is said quietly on that message ("Cleared at 20:13") with no new message. The villa still sends every alert's first message itself, at once, whether VESTA is running or not; without VESTA it repeats and sends its all-clear as before.

## 0.12.563

- An alert handed over to someone who did not have it yet now rings on their phone: it is theirs to act on. Where the chat already shows the alert, its message is still edited quietly in place.

## 0.12.562

- When an alert you closed with "Not a problem" ends later (a door locked at last), its card stays where it was and quietly gains the end ("Not a problem at 18:25 (Owner). Cleared at 20:13."): no new Telegram message, no new notification.

## 0.12.561

- **A part turned off on purpose is not "missing".** A device with a part turned off in the villa's system (a camera's
  second picture, say) was reported "missing from the villa's system". Turned-off parts are no longer watched, and
  such a fault closes at the next check: "Closed: this part is turned off in the villa's system, and turned-off parts
  are not watched." A part really deleted is still reported.

## 0.12.560

- **Tidier inside, same on screen.** VESTA now decides in one place what to do after checking an alert's devices again
  (close it, reopen it, say a device stopped or started answering, keep a "Not a problem" quiet), and lays out and
  reads back its Telegram messages in one place. Every message and card looks exactly as before.

## 0.12.559

- **One message for a critical device offline, whatever the villa's wait.** VESTA now reads how long the villa's
  critical-devices automation waits before it alerts (10min today) and holds its own offline message 5min longer. Change
  that wait in the automation and VESTA follows within minutes. If the automation is switched off, VESTA tells the
  device offline without waiting.
- **"Gives no reading right now" instead of "does not answer".** On an alert's card, a device that is there but has no
  value at the moment is now said so. "Does not answer" is kept for a device that is really offline.
- **An offline fault no longer closes too early after a restart.** A device's other sensors showing no value while the
  villa's system starts up no longer count as the device being back.

## 0.12.558

- **One place decides whom an alert's first line names.** The first line and the "(to: …)" on the bottom line now come
  from the same answer, worked out once, so they cannot drift apart again in a new case. Nothing looks different on
  Telegram or in VESTA UI.

## 0.12.557

- **A message's first line and its bottom line agree on whom.** The first line now names exactly whom the step on its
  bottom line went to: a still-there sent to Owner & FM reads "#288-P1, Owner & FM (existing)" in every chat (it said
  "Owner" in the owner's chat, from the escalation before it). A step that went to one role still names only that role.

## 0.12.556

- **Telegram messages are shorter: one status line, the latest.** No more "Status:" heading and no pile of status
  lines: each message ends with one line saying where it stands now, replaced at each step. Every step is still kept,
  and the Cockpit card in VESTA UI still lists them all.
- **Whom a message is to is in its first line.** "#287-P1, Owner & FM (closed)", "🔔 Visitor at Parking Doorbell,
  Owner & FM (closed)": the separate "To:" line is gone, for every kind of message.
- **"#288-P1" opens its card.** Once VESTA UI 2.496.998 or later has been opened through its public (Cloudflare)
  address, the whole "#288-P1" is a link to VESTA UI's Cockpit with that card highlighted; until then it looks as
  before.
- **The villa's own messages:** the new `vesta_message.yaml` and `vesta_message.jinja` give the villa's doorbell
  messages the same look; paste the `.yaml` first, then the `.jinja`.

## 0.12.555

- **VESTA UI now knows which part of "Ask VESTA" is down.** Each reason the Agent sends names its part: hearing
  (speech-to-text), answering (the AI) or the voice. VESTA UI 2.496.923 or later then marks only what does not work:
  with only the voice down, talking still works and no 🚫 is shown.

## 0.12.554

- **"Ask VESTA" and Telegram now agree on whether the AI can answer, day and night.** Before, only chats and reports
  told the button about a problem: if the credit ran out at night, while only alert photos and translations used the
  AI, the button stayed "ready" and you were not told. Now every use of the AI tells it, and you are told on Telegram
  ("The AI cannot answer") whichever use met the problem.
- **After a top-up, the button clears by itself within about 5 minutes.** While there is no credit, the Agent asks
  Anthropic a one-word question every 5 minutes: refused, it costs nothing; the first one answered costs a few
  millionths of a dollar. Before, only a chat or report that worked cleared it, which could take most of a day.
- **You are told when the AI answers again.** After "The AI cannot answer", a second message, "The AI answers
  again", says it works once more.
- **An empty key says the key is missing.** With no Anthropic key in the app's Configuration, the button and Telegram
  say "no Anthropic API key is set" instead of "Anthropic refused the API key".
- **"Cannot hear" follows real spoken questions.** A question heard clears it; a question that could not be written
  out any way shows it. Before, it read only the villa's voice settings, while questions are heard by Whisper directly.
- **An alert about several devices is checked on all of them.** Its "still there?" check, its "expected" check and
  its wording now read every device the alert names, one way.

## 0.12.553

- **The Agent now tells VESTA UI when asking VESTA is not fully working.** Every minute it checks three things: that
  the villa's speech-to-text is running (to hear a spoken question), that the AI answers (the Anthropic key is
  accepted, Anthropic can be reached, there is credit), and that the villa's voice is running (to answer aloud).
  What is not working is shown on VESTA UI's "Ask VESTA" button (VESTA UI 2.496.917 or later), and is taken away
  within about a minute once it works again. Checking the AI costs nothing.

## 0.12.552

- **"Does not answer" no longer stays on an alert once the device answers again.** When a device of an open alert
  stopped answering, the alert said "... does not answer: VESTA cannot tell if it is right. Still open." When the
  device came back with its problem still there, nothing was said, so that line stayed on the card for days while
  the villa's system read the device fine. The alert now says once "It answers again: ... Still open." An alert
  already showing the old line keeps it until its next message.

## 0.12.550

- **One problem on the card for a low battery, this time for real.** 0.12.547 was meant to close the nightly check's
  "replace within the week" fault when the villa's Low battery alert already follows that battery. It did not on the
  villa: the alert names the device's "battery low" signal, and the check only recognised the percentage sensor.
  It now recognises both. Within 5 minutes of the update, Motion6's "New fault" line closes with "Followed by alert
  #221, which follows this battery" and the card shows one problem.
- **The same rule for an offline device in every case.** A device offline that the villa's alert already follows no
  longer keeps a second fault of the nightly check when that alert names several devices at once, or when you
  answered it "Not a problem" while it lasts.
- **"Villa silent" cannot be sent because the Agent itself was stopped.** The fix of 0.12.549 is now built in properly
  and checked by a test: silence is counted from the Agent's start, and an Agent restarted during a real silence
  does not announce the villa as back before it has heard it again.

## 0.12.549

- **No more false "Villa silent" alert when the VESTA Agent starts.** After the Agent had been stopped for a while
  (10 hours on 01/12), its first check at start compared the clock with the last contact from before the stop and
  sent a P1 "No contact with the villa's system. Villa silent since Mon 30/11 23:58", although the villa was
  answering. The Agent now counts silence only from the moment it starts: it cannot know about the time it was not
  running.

## 0.12.548

- **The VESTA Agent now runs even when its Anthropic key is missing or refused.** Until now a key that stopped being
  accepted kept the whole Agent stopped: a repeating alert became a new Telegram message every half hour instead of
  one card, faults were not read again and the night check did not run. Now the Agent starts anyway. Alerts are kept
  as one card each, faults are followed and the night check runs. Only what the AI itself does is missing until the
  key is accepted again: answers to questions, translations (cards stay in English) and written reports. The app's
  log says "starting without the AI" with the reason.

## 0.12.547

- **One fault for a low battery, not two.** When the villa's own Low battery Automation has alerted about a battery,
  the nightly check no longer shows its own "replace within the week" or "replace now" fault for the same battery.
  One already open closes within 5 minutes, saying "Followed by alert #221, which follows this battery." The alert
  keeps the buttons. If you answer the alert "Not a problem", that answer stands for the battery too. A battery no
  alert covers keeps its nightly fault as before.

## 0.12.546

- Behind the scenes: an alert's close is kept as one Status line by one rule. A close can be told up to three times
  (the closing message, the close in the words of who closed it, and the close once its watch is over); the one
  that says most takes the line. Before, three parts of the VESTA Agent each decided this on their own, which is
  where "one close told twice" came from (#118). The only visible difference: a watch's end can no longer leave two
  "Cleared" lines for the same close.

## 0.12.545

- Behind the scenes, nothing you see changes. An alert's card (its title, "To:", Status lines and bottom line) is now
  drawn in one place for each reader, whether VESTA sends the message itself, takes over the villa's own message, or
  refreshes the copy in another chat or on VESTA UI. A change to the Status lines is made once instead of in each of
  those places.

## 0.12.544

- Behind the scenes, nothing you see changes. Whether a device that is offline belongs to the critical-devices
  Automation's alert or to the maintenance check is now decided in one place, for the 02:00 check and the 5-minute
  check alike, so one offline device keeps one message. Whom each priority reaches is now read one way for VESTA's
  messages and for the villa's own, so both always say the same "To:".

## 0.12.543

- **"No action needed" is said as pressed.** A Cockpit close with "No action needed" was recorded as "Done in the
  Cockpit" in the alert's own reply line; it now says "No action needed in the Cockpit".
- Behind the scenes: what each close button means (Done, No action needed, Not a problem) is now decided in one
  place, and so is where an alert stands (open, closing, waiting to be checked, held, watched, over). Messages and
  buttons are otherwise unchanged; the next change to them is quicker and less likely to come back wrong.

## 0.12.542

- **The villa follows the VESTA Agent's settings by itself.** Whom each priority reaches, what "Follow the VESTA
  Agent" means for each kind of Automation, and the words of the villa's own messages are now sent by the VESTA Agent
  to the villa's system, which keeps them through restarts. A change to the alert desk reaches the villa's own
  alerts within 5 minutes: no villa file needs editing any more. With the VESTA Agent stopped, the villa keeps the
  last values it was given.
- The alert buttons' words are now checked against the ones VESTA UI shows, so both always say the same.

## 0.12.541

- **A critical device offline is a P1.** "Follow the VESTA Agent" now gives the critical-devices Automation (CRITICAL
  Device offline) priority P1: its alert goes to the owner and the FM, not to the FM only.

## 0.12.540

- **One message for a critical device offline, the alert's.** When a device the villa's critical-devices Automation
  watches went offline, the night check's "devices offline" message and the Automation's alert both reached the FM,
  a minute apart. The check now leaves such a device to the Automation's alert for 15min (setting "alert wait
  minutes"); it tells the device itself only if no alert came by then.
- **"All back to normal." only when everything is back.** A message whose device was taken over by an alert said
  "All back to normal." while the device was still offline. It now keeps its title; its Status line still says which
  alert follows it.
- **"Happened again:"** replaces "Back again:" in the night check's messages: it means the problem came back, not
  the device.

## 0.12.539

- **"Not a problem" holds until the problem is over.** It used to stop the villa's Automation repeating an alert for
  24 hours only, so a door left unlocked on purpose came back the next day. It now holds until the door is locked (or
  whatever the alert reported is right again): the all-clear still comes, and the next time it happens is a new
  alert. Needs the villa's "CRITICAL Condition" blueprint of 23/11/2026, already saved.
- While an accepted problem lasts, VESTA reads the device again every few minutes, so a restart of the villa's system
  days later does not bring it back as a new alert.

## 0.12.538

- **A follow-up on an alert starts with ⚙️ alone.** A reminder, an escalation, a "still open" or a "back" line used
  to start with ⚠️ ⚙️; it now starts with ⚙️ only, and ⚠️ is kept for a new alert. The same goes for the villa's own
  messages once its message template is updated.
- **An escalation counts from the alert.** It said "No answer from FM, 30min after the reminder", a reminder the
  owner's chat never shows. It now says how long it has been since the alert: "No answer from FM, 47min after the
  alert".

## 0.12.536

- **Each fault card in the VESTA UI says what made it.** VESTA now tells the VESTA UI which villa automation raised an
  alert, or which maintenance check found a problem ("Missing device", PM-MISSING, …): the card's (?) pill shows it
  (VESTA UI 2.496.854 or later). Faults already open get it within a few minutes.
- The maintenance check names live in the preventive-maintenance skill's new words.yaml, editable there.

## 0.12.534

- **The villa's all-clear joins its alert's card, even after a restart.** When the villa's system restarted while a
  "Not a problem" alert was still there, its all-clear ("Cleared on …") stayed a separate message in the chat. It now
  becomes the alert's card, as it does without a restart.

## 0.12.533

- **"Not a problem" closes the alert at once, on Telegram as on the tablet.** The card turns "(closed)" and struck
  straight away, ending with "✅ Not a problem at 12:15 (Jm).", with no 1-hour watch. If the problem is over and later
  comes back, it is a new alert with a new number. "Done" keeps its watch as before.

## 0.12.532

- **"Not a problem" stops the villa's repeats.** Pressed on Telegram or in the Cockpit, VESTA tells the villa's alert
  rule to stop sending that alert every 30 minutes. The all-clear still comes when the problem is over. If it is still
  there 24 hours later, the rule repeats again. "Done" does not stop the repeats.
- If VESTA is off or not set up, the villa's rules repeat as before: the villa's system never waits on VESTA.

## 0.12.531

- **"Not a problem" ends like every other close.** The card reads "(watch)" for 1 hour, then "(closed)" and struck, at
  the same moment the fault leaves the tablet's watch list, even if the problem is still there (the door left unlocked).
  Its last line then says so: "✅ Closed at …: still there, accepted as not a problem."
- **The villa's repeats after it keep their times on the card:** "Still there at 21:56, 22:26 since 21:31".
- The change of 0.12.529 and 0.12.530 that kept such a card under watch until the problem ended is undone.

## 0.12.530

- **An alert closed by an older version while it was still there is under watch again.** At its next repeat, its card
  (#208 tonight) no longer says "(closed)" and is no longer struck: it reads "(watch)", "✅ Not a problem …" and the
  repeat times under it, until the villa says the problem is over.

## 0.12.529

- **An alert marked "Not a problem" is never closed while it is still there.** The door left unlocked: its card stays
  under watch, not struck, for as long as the villa's system keeps repeating it, and closes ("Cleared at …") when the
  villa says it is over (the door locked).
- **Each repeat shows its own time, on the card's last line:** "Still there at 21:56, 22:26, 22:56, 23:26 since 21:31",
  so every ping adds something you can see. Past six repeats, the latest six and how many in all.

## 0.12.528

- **Your edits to the alert desk's words reach every line.** A villa that edited its alert desk's words now sees its
  own words in a visit's last line too ("monitoring until …"), not the release's.
- **/investigate finds the same devices as the chat.** For the same words: a room's other name, a word without its
  accents, "bedroom" for every bedroom, and never a device from another room whose id only contains the room's name.
- **"Since your last answer" keeps the right items** when the villa's alert steps are in its own time and the answers
  in UTC.
- Behind the scenes: a Cockpit fault card's fields are kept up to date from one table, and every stored time is read
  and compared in one place.

## 0.12.526

- **A problem accepted as "Not a problem" shows each repeat in its Status.** While the villa keeps repeating it, the
  card has one line, updated each time: "Still there at 18:46, 11 times since 13:30". It is a line of the facility
  manager's card (and the tablet's), not of the owner's when the owner was only brought in by an escalation.

## 0.12.525

- **One card for a problem accepted as "Not a problem".** While the villa keeps repeating it (a door left unlocked on
  purpose), each repeat no longer stays a "New alert" message of its own every 30 minutes: it becomes the alert's one
  card again, still saying "Not a problem". The repeats already sent today stay; delete them by hand.
- **Approval messages can no longer be left behind with live buttons either.** A copy cut off by a restart now gets
  its buttons removed with the others.
- Behind the scenes: VESTA decides in one place whether an alert is the same problem as before, and one part of it
  sends, records and replaces every Telegram message. A Cockpit reopen of an alert VESTA had seen clear now waits its
  full time again before closing it on its own.

## 0.12.524

- **Lists in time order everywhere.** The villa writes some times in UTC and some in its own time; the lists in
  reports, investigations, VESTA's own status and a visit's passes now follow the real time, as the alert photos
  already do.

## 0.12.523

- **The alert says the villa's real state.** When a door is unlocked while the villa is only waiting for the house to
  go quiet (not yet empty), the alert says "opened while the villa waits for indoor quiet" instead of "while the
  villa is empty", and "What to do" no longer claims the villa was empty.
- **A lock opened by someone else is said honestly.** VESTA no longer writes "opened at the lock": it only knows the
  villa's system did not open it, so the line reads "Outdoor entrance Lock unlocked, not by the villa's system". Each
  unlock shows on its own line with its own "locked again" time.
- **Each step gets its own photo.** When the photos of a step show nothing moving yet (the camera's picture lags a few
  seconds behind the movement), VESTA looks through that camera once more a few seconds later and keeps that picture
  if something is there. A photo of an empty scene is still never kept.
- **Photos in time order.** The alert's photo sheet, "All photos" and the VESTA UI show the photos strictly in time
  order after the main one: an outdoor camera's photo no longer jumps ahead of a room's photo taken earlier.

## 0.12.522

- **Each Telegram chat lists only its own steps.** Under "Status:", the facility manager's chat no longer lists the
  owner's escalations, and the owner's chat shows when the alert first started, its own escalations and, once it was
  escalated, how the alert ended. The owner's chat is no longer edited for the facility manager's reminders and
  still-there alerts. The tablet and the VESTA UI still show every step.
- **"Not a problem" holds while the problem lasts.** If the villa keeps repeating the same alert (a door left unlocked
  on purpose), VESTA records it quietly: no "Back", no reminder, no new message. Once the villa says it is over (the
  door locked), the next time is a new alert as usual. If the villa goes a whole day without repeating it, the next
  alert also opens as usual.
- **No more old copies of an alert left with live buttons.** A message sent just as VESTA stopped for an update is now
  removed or turned into a link to the newer one; VESTA lets work already under way finish for a few seconds before
  stopping; and when Telegram does not answer, a message is no longer sent twice.
- **A long visit keeps a clean story.** Each place and room keeps one line, in time order, however many steps the
  visit has; a lock opened again shows on its own line and no longer rings as a new, stronger alert.

## 0.12.521

- **No photo of an empty scene.** When none of the photos taken for one step of an alert shows anything moving, VESTA
  keeps none of them: the step stays in the alert's story, without a picture of nothing. A room judged by its noise,
  set off by people elsewhere in the villa, no longer adds photos of an empty room. The AI is not asked to choose among
  such photos either.

## 0.12.520

- **The AI's photo choice no longer runs out of time.** About half of today's burst choices were stopped after 15
  seconds, so no photo was picked by the AI and no green rectangle drawn. The AI now answers straight away, without
  thinking first, in a few seconds, and has up to 45 seconds; the message never waits for it (after 4 seconds it goes
  with a photo, which the chosen one replaces when it comes).
- The AI's answer is only read where it gives the photo and the rectangle as asked, and each answer is written to the
  log, so a misplaced rectangle can be checked against what the AI said.
- On the Costs tab, a run stopped at its time limit no longer reads "Stopped by a restart of the agent": it reads
  "Stopped before its end".

## 0.12.519

- **A green rectangle shows who the AI found on the photo.** With the Presence Guard's Photo set to a Burst picked by
  an AI (Haiku, Sonnet or Opus), the AI now also says where the person, vehicle or animal is on the photo it keeps,
  and VESTA draws a green rectangle around it on the saved photo, so the Telegram message and the VESTA UI card show
  it. When the AI sees nobody, or with Burst (Change detection), the photo stays as taken.

## 0.12.518

- **Every photo the siren takes reaches the alert card in the VESTA UI.** When the siren was offered, the photos VESTA
  took of the cameras were kept in VESTA's own folder and sent to the tablet as pictures, with a size limit: on a visit
  with many cameras some were left off the card. They are now saved in the villa's photo folder (/media/vesta) with
  the villa's own visit photos, so the VESTA UI shows every one, and the villa's nightly clean-up removes them like
  the others. A camera photographed again during the same visit keeps only its newest photo.
- The photos kept in VESTA's own folder by earlier versions are moved into the villa's photo folder when VESTA starts,
  and that folder is then removed: nothing is left behind.

## 0.12.517

- **A visit's photo can show who is there, not the empty scene a moment before.** The Presence Guard has a new
  "Photo" setting: "Fixed delay" (one photo after the wait, as before) or a burst: up to 3 photos of a step, about
  1.5s apart while the motion lasts. VESTA keeps the one that shows a person, a vehicle or an animal best and deletes
  the others; the same "Photo" field chooses how: "Burst (Haiku)", "Burst (Sonnet)", "Burst (Opus)" or "Burst (Change
  detection, no AI)". Each step has one photo on Telegram, in "All photos", on the VESTA UI card and in the villa's
  record. If the AI fails or takes too long, the photo most different from the first is kept. The alert never waits
  more than a few seconds for the choice: it goes with the last photo, and the chosen one replaces it once known. The
  AI's cost is on the Costs tab ("Visit photo choice").
- **A first motion that waited for a second one keeps its own photo.** The photo taken at its own moment is the one the
  visit shows, no longer a new one taken when the visit opens, up to a minute later.

## 0.12.516

- **An escalation says what the settings waited.** It read "No answer from FM after 45min" even when the reminder had
  waited for a visit to go quiet and much longer had gone. It now reads "No answer from FM, 30min after the reminder"
  (the escalation comes that long after the reminder: "escalate after" minus "reminder after").
- **On the alert card in the VESTA UI, the escalation's words are on the escalation's own line.** When a visit had
  another step after the escalation, "No answer from FM …" was listed last, under that later step, and the escalation
  was said twice. It is now one line in its place: "Escalation sent 12:27: No answer from FM, 30min after the reminder
  (to: Owner)".

## 0.12.515

- Nothing changes in the VESTA Agent itself. Its copy of the villa's visit package now matches the villa's: it names
  the script VESTA tells the villa with and the "VESTA reminder after" setting, so the Presence Guard no longer asks
  for them.

## 0.12.514

- **A step Telegram did not deliver stays in the alert's story.** When Telegram refuses a chat (someone who never
  pressed Start) or "Agent replies on Telegram" is off, the reminder or escalation still reaches the VESTA UI, and it
  now stays listed in the alert's Status at the next step, in its "To:" line and in the fault's story in the Cockpit.
- **The alert card in the VESTA UI keeps Done and Need help while any chat still shows them.** It used to take the
  buttons of whichever chat's message was updated last, so one chat's settled message could take them off the
  VESTA UI.
- An alert still open from before the VESTA UI kept alert cards (October) gets its card at its next step, no longer at
  start.

## 0.12.513

- **A night check that waited out a restart runs again even when the VESTA Agent itself restarted in between**, as
  after a full reboot of the villa's box. It still runs only once, and not at all once the next night's check has
  come.

## 0.12.512

- **A night check that rests during a restart now runs again once the villa's system has settled**, instead of
  waiting for the next night: that night's new faults are no longer skipped. It rests whatever day it checks, and also
  when the villa's system restarted while it was still reading, even if it had settled by the end. A Done pressed on a
  missing device waits for the settle too, like every other change.
- **The log's fault lines follow the fault cards.** "Fault opened", "reopened", "reworded" and "closed" each say what
  happened to a card in the VESTA UI, for example: Fault reopened: "Pump weak" (the night check: Back again.). A
  one-night note that never had a card is no longer logged as a fault, and a card given new words says what it said
  before.
- **A starter skill is no longer taken for "edited here" because a tool left a cache folder inside it.** Such
  leftovers (cache folders, hidden files) are never copied, compared or counted in a skill, and a release refuses to
  ship while the starter skills hold one.
- **A report's step that only closes a fault or edits a message is now carried out**; before, it was carried out only
  when it also sent something.

## 0.12.511

- **The night check also rests while the villa's system restarts.** Like the 5-minute check since 0.12.509, it now
  opens and closes no fault while the villa's system is starting and for 5 minutes after; that night's new faults
  wait for the next night, and the 5-minute check reads the open ones again once it has settled. Every check now
  takes the same 5 minutes (the setting the VESTA Kiosk uses), even if that setting cannot be read: the 10-minute
  setting the night check and the investigation kept for themselves is gone. A device that dropped while the villa's
  system was stopped is the restart's, not a reconnect of its own.
- **Every fault opened or closed is now a line in the VESTA Agent's log**, with its words, which check did it and how
  it ended, for example: Fault closed: "The automation 'Server room person' watches 1 device that no longer answers"
  (the check every 5min: Cleared: back online.). A check that rested during a restart says so in one line.
- **A device that answers with no value is not "back" until that has lasted 5 minutes.** A device still loading after
  a restart answers that way first; its "watches 1 device that no longer answers" fault now stays open until it
  really answers, the same test that opened it.

## 0.12.509

- **VESTA's 5-minute check now rests while the villa's system restarts.** On 13/11 at 14:49, two minutes after a
  restart, it cleared "The automation 'Server room person' watches 1 device that no longer answers" and the same for
  "Outdoor motion at night", while that camera's detection was still offline: they moved to Watch with "Cleared on
  13/11/2026 14:49", and nobody had pressed anything. While the villa's system is starting, and for 5 minutes after,
  the check now opens and closes nothing (0.12.506 covered only "missing"); it reads everything at its next run.
  Those two faults come back as open at tonight's check, since the device is still offline.

## 0.12.508

- **Every message's "To:" says "FM", never "Facility Manager".** The daily report read "To: Facility Manager" just
  above an alert reading "To: FM". Reports, notes and approvals now say "To:" the way alerts do, from the one set of
  short words (the VESTA UI's own profile words); "Facility Manager" stays where a role is named in a sentence.

## 0.12.507

- **A villa message that is over says "(closed)" in its title, as VESTA's closed alerts do.** A doorbell opened or not
  answered had its text struck but kept its plain title; it now reads "🔔 Visitor at Parking Doorbell (closed)". The
  word is the one VESTA's alerts use ("#92-P2 (closed)"), written in one place for both, and it stays as it is when
  VESTA draws the message in another language. Copy the new vesta_message.jinja into the villa's custom templates.

## 0.12.506

- **No more "missing from the villa's system" while the villa's system restarts.** On 13/11 a restart (stopped 14:43,
  started 14:47) opened that fault for the LED Strip and the weather station while their integrations were still
  loading; both were back three minutes later. VESTA now says nothing is missing while the villa's system is starting,
  nor for 5 minutes after it started: a device really removed is reported at the next check after that. The 5 minutes
  are the same setting the VESTA Kiosk uses after a restart (one value for both apps).

## 0.12.505

- **An alert's "To:" now says who that copy was sent to**, in each chat. The facility manager's still-there reads
  "To: FM"; the owner's escalation copy reads **"To: Owner (escalation)"**, so the owner sees why they got a P2.
  Before, every copy said everyone the alert had reached so far ("To: Owner & FM" even in the facility manager's chat,
  after an escalation the day before). The Status lines still say who got each step.
- The tablet's card, which is everyone's, names everyone the alert went to, with the same note: "To: Owner
  (escalation) & FM".

## 0.12.504

- **A "has not run" alert is held while nobody was there to use the device.** Every night VESTA learns, hour by hour,
  which devices run only when people are in (a house pump drawing water, a jacuzzi pump), from their own runs and the
  villa's "Villa empty" sensor. Nothing to set: a device that also runs while the villa is empty (a fridge, a pool pump
  on its timer, a pump that must turn anyway) is never held.
- For such a device, its "has not run" alert gets its number as usual, but nobody is asked: its card says why, for
  example "Expected: Pump runs only when people are in, and nobody has been in since Wed 11/11/2026 20:11. It becomes an
  alert after 6h with people in and still no run." On the tablet it is on **Watch** (VESTA Kiosk 2.496.782 or later).
  Once people have been in that long and it still has not run, the facility manager is asked as for any alert
  ("Still no run once people had been in for 6h"). It closes on its own when the device runs.
- The night check no longer reports such a device as "ran shorter than expected" or "did not run" on a day the villa
  was empty, and the daily report lists a held alert under "Also noted (no action needed yet)", not "Still open".

## 0.12.502

- **Knowledge › Devices replaces the two tabs "Device kinds" and "Device links".** One list, one line per device:
  what it is (its kind), whether the night check compares its running hours with a schedule ("Checked" or "Not
  checked"), and when not, why, in plain words. A switch above the list shows All, Checked or Not checked.
- A device's **Edit** opens its kind and its three links (Schedule, Normal power, Run hours) under its line, each a
  list to pick from, saved at once as before.
- Why a device is not checked is said plainly, on the page and in the night's notes. For example, the Onsen pump:
  "Its schedule, Onsen Pump Expected Runtime, is used only by the automation onsen_pump_daily_schedule, switched off."
- **The (i) texts on the Agent's page are 50% wider**, use the screen's full height when they need it, and stay open
  while the pointer is on them, so a long one can be read to the end.

## 0.12.501

- On the Agent's page, everything that does the same job now looks the same on every tab, because each is drawn by
  one piece: the buttons, the pills, the switches, the notes at the top of a tab, the headings inside a box, the
  tables and the words of an empty list. A change to one of them now shows everywhere at once.
- The notes at the top of a tab have one look: amber when something is worth a look ("AI jobs are not set", "The
  agent uses this skill without…", "another version of this skill"), red only when something is refused or broken.
  "The agent uses this skill without…" was red although the skill still works.
- What is locked or simply off is grey, never red: the tools that are "Never available", a tool a skill works
  without. Red stays for what needs attention (a device that is gone, a skill not working).
- Every table has the same lines between its rows and the same headings; the rows of "Allowed actions" are a little
  taller for it.
- "Acting on the villa": its switch is at the right of its title, where every other box keeps its control.
- A small pill is one size everywhere (Knowledge, Limits, Skills, Rules): some were stretched to their row's height,
  some were smaller. A tool's use reads "used 12× in the last 7 days".
- Overview › Import a setup: one button of the page's own, "Choose the setup file", in place of the browser's grey
  "Choose file… No file chosen".
- The Limits tab's lists of words are switches, like every other on/off of the page.
- Nothing else changes: no tab, no setting and no wording of a message moved.

## 0.12.500

- Every date on the Agent's page is in the villa's time and written as the messages write it ("10/11/2026 09:01").
  The page used the time of the device it was read on: read from another country, a run showed an hour that was not
  the villa's.
- The page comes back where it was. A reload, or the address sent to someone, opens the same tab, the same sub-tab
  (in Costs, Rules, Knowledge, Limits or a skill), the same skill and its file, the same Costs period. It always
  reopened on the tab's first view. Back from the Limits tab returns to the skill, the file and the place in the
  page it was opened from.
- On a phone, the Limits tab reads from the left: what a limit is, then its value, then who is told. The sentence
  was pushed to the right edge under a label.
- A limit that tells nobody shows "Nobody is told" in grey. It was red, the colour of something that needs attention.
- The Costs tab's figures are never cut in two ("US$ 10.68" stays on one line); on a phone they stand two a row.
- A scheduled job's time is picked, not typed: how often (each day, each week, each month, each hour), the day,
  then the hour and the minutes. A job the VESTA UI's "Next check" follows runs every day, so it offers its hour
  only.
- A skill's "(file)" beside its tab answers a press over the tab's whole height: it was a few letters wide and easy
  to miss on a phone.
- The page says "VESTA UI" wherever it said "VESTA Kiosk" (the Limits tab's sentences, Knowledge › Asleep devices,
  the set-up page).

## 0.12.499

- On the Agent's page, a list that is not in time's order turns its pages with "‹ Previous" and "Next ›": the Limits
  tab, a skill's "When it runs", and the Costs tab's tables by job, by model and by tool. They said "‹ Newer" and
  "Older ›", which is true only of the lists that are newest first (the scheduled jobs, the changes, every AI run):
  those keep their words.
- The Costs tab's chart is drawn again when the screen changes width (a phone turned, a window resized). It kept
  its first drawing, squeezed or stretched, its letters smaller or larger than the page's.

## 0.12.498

- The version beside "VESTA AGENT" at the top of the Agent's page shows on every tab. It was empty when the page
  opened or was reloaded on a tab other than Overview.
- Every date on the Agent's page is written the same way, without seconds. Overview's "Ran at" column and the
  Rules tab's "read …" line for the villa's tools still showed the seconds.
- Nothing else changes in what the page shows. Its repeated pieces (a save and its answer, a search box, a card of
  tabs, the light and dark colours) are now written once, and code that nothing used is removed.

## 0.12.497

- A problem that comes back on the same day is told as back. A critical device offline a second time in one day
  sends "Back again: … (2nd time in 7 days)" at once, and its fault in the VESTA UI opens again with its count.
  Before, only a return on a later day was told: the same day stayed silent until the night check.
- A night-check or devices-offline message whose problem comes back now says so itself: "Back at 21/10/2026 02:00",
  its "Cleared" line struck, its title no longer "All back to normal." The "Back again" message that follows says
  each thing once: no "Back at …" line added every night while the problem is simply still there, no "Closed on …:
  it did not come back." repeated night after night.
- Messages this had left on "Cleared …: watched until 02:00." although their problem came back are corrected at the
  next check (within 5min of the update).

## 0.12.496

- In chats that read another language, a Status no longer carries an English weekday: "Toujours là: 4 fois depuis
  06/11/2026 18:20" where it read "depuis Fri 06/11/2026 18:20" (the same for "Villa silent since"). English keeps
  "since Fri 06/11/2026 18:20".
- The weekly page's alert tile reads "7 alerts: 2 critical, 1 still open", as the Monday message does. It read
  "7 critical alerts", which called every alert of the week critical.

## 0.12.495

- Nothing changes in what you see. Each night-check rule is now described in one place, and a visit's steps (the
  villa told, its photos, the siren's snapshots) run in one place: a fix there is made once.

## 0.12.494

- A visit's "+N more photos in the VESTA UI" line counts the cameras the siren snapped too: before, the photos those
  snapshots pushed off the Telegram picture were never mentioned. A card redrawn after the siren's question keeps
  its "Siren offered" line.

## 0.12.493

- In chats that read another language, a message's Status lines are in italics and an older line is struck, as in
  English chats.

## 0.12.492

- A doorbell message that is over (the gate opened, or nobody answered) has its text struck, like a closed
  alert, in every chat's language: what still waits for you stands out.

## 0.12.491

- Nothing changes in what you see; releases check more before they go out, so a broken update is caught before it
  reaches the store instead of 40min later.

## 0.12.490

- Nothing changes in what you see; reminders and escalations are simpler inside: one place decides when an alert's
  reminder or escalation is due (the villa's own reminder counts as the one reminder), and each step of a visit is
  confirmed to the villa at once, then its messages told, always in that order.

## 0.12.489

- Nothing changes in what you see; the alerts are simpler inside: whether a step rings is decided in one place, the
  siren question only ever goes on the alert itself (an Owner chat that missed the alert gets it, with the question
  on it), and the photo sheet of a visit is made in one place, so every copy shows the same picture.

## 0.12.488

- When someone presses Need help, the message forwarded to the Owner rings again, so a request for help is never missed.

## 0.12.487

Fewer notifications for one alert (needs VESTA (dev2) 2.496.757 or later for the pop-ups):
- The siren question is on the alert itself: the Owner's copy of a visit's card gets "🚨 Sound siren" and "No siren"
  on their own row, and its Status says "Siren offered to the Owner 08:47: waiting for your answer". No separate
  "Approval request" message any more, on Telegram or in the VESTA UI. Only the Owner's own press sounds the siren;
  unanswered, refused or expired, nothing is done and the buttons go. The facility manager's copy never has them.
- One reminder per alert, and only once the alert has gone quiet: while a visit keeps getting new steps, the "No
  answer after 15min" reminder waits until 15min pass with no new step.
- A message rings only for the first alert, its return, a stronger step (a door or a lock opened), the siren question
  and the one reminder. Everything else (an escalation, a repeat, an answer, a close) quietly updates the card you
  already have, keeping its pictures; the VESTA UI pops up only for the same steps.
- A visit's card sent again (the reminder) keeps its photos instead of becoming a text message.
- Each step of a visit is acknowledged to the villa at once, so the villa no longer takes the visit back and posts its
  own extra message while VESTA is still updating the cards.
- "+3 more photos in the VESTA UI" on Telegram (it said "on the tablet"); the line is no longer shown in the VESTA UI
  itself, which shows every photo. Every other text that said "the tablet" now says "the VESTA UI".

## 0.12.486

- A visit's card on the tablet now shows the camera pictures VESTA took when it offered the siren, the same photos as
  its Telegram picture (needs VESTA (dev2) 2.496.756 or later on the tablet).

## 0.12.485

- Nothing changes in what VESTA does; fewer checks before each release.

## 0.12.484

- A maintenance fault judged on a whole day (a pump's daily energy or run time, a tank's highest level) no longer says
  "next check within 5min" on the tablet: its verdict can only change once the next day has finished, so its card now
  says the nightly check's time ("next check 02:00").

## 0.12.483

- Nothing changes in what VESTA does; releases are simpler and faster.

## 0.12.482

- A visit's photos are put in one order everywhere VESTA shows them: the strongest step's photo first (the large one
  on the Telegram picture), then the others oldest first. "📷 All photos" now starts with that photo too.

## 0.12.481

- Every Telegram copy of an alert now shows the same Status, in its chat's language: the owner's group, joined at an
  escalation, no longer shows only its own steps, and "(to: …)" says who was told each time.
- Every copy is updated at every change of the alert (a reminder, a return, a close, a press), whichever chat the step
  was sent to. Before, the owner's group could still read "Cleared … Watch 1h" on an alert that had come back and been
  closed since.
- The tablet's short story of an alert says the same lines as Telegram ("Reminder sent (to: FM)", "Back, 2nd time in 7
  days (to: FM)"), each with its own time beside it.
- A press in the Status says where it was made: "🆘 Need help on Telegram at 11:18 (Wayan)".

## 0.12.480

- Nothing changes on screen. Whether a visit is still open or already over, since when and why, is now worked out in
  one place, the same way when a signal arrives, when VESTA restarts and at the regular check, so a visit the villa
  closed while VESTA was off can only appear once, as a closed card.

## 0.12.479

- A visit's Telegram card with two photos or more has a "📷 All photos" button on its own row: it sends every photo of
  the visit, whole, oldest first, each named with its camera and time ("Parking · 11:57"), as a reply to that card in
  that chat only, in albums of up to 10. Pressing it again later sends the photos as they are then.
- The card's picture now holds up to 9 photos, and no photo is cut any more: the camera's own date, time and name stay
  visible, with dark bands beside a photo of another shape.
- On the tablet, a card's state line is now short ("Reminder sent 11:43"); the rest of what was said ("No answer after
  15min. Seen at … Was this visit expected? (to: Owner & FM)") is a Status line just above it. Telegram is unchanged.
- "+N more photos on the tablet" is always the last Status line, just above the state.

## 0.12.478

- Every visit's Status now says when its alert was sent ("Alert sent 11:24 (to: Owner & FM)"), from its first message,
  even when nothing stronger came after the first signal.
- When someone is seen inside the same room again, its line now spans both moments ("Someone is inside (Living Room)
  at 11:24–11:28"), like the cameras' lines; a sound or a person seen again in the same room too.
- Updates are prepared faster: a change to the shared test setup no longer re-runs all 2,000 tests on the developer's
  computer; the store's build still runs them all.

## 0.12.477

- At each step of a visit, the tablet's card now changes its name and its "monitoring until" together with its words,
  instead of about 15 seconds after Telegram.
- Cleaned up after the presence automation's switch to visits: VESTA no longer keeps the old way of handling presence
  alerts one by one (its separate "Camera snapshot" messages before the siren question, its own siren count across
  alerts, its "repeat counted" timer for presence). Nothing changes for the other alerts. The siren question of a visit
  is unchanged: a reply to the visit's card, its pictures in the visit's photo sheet, only the owner can approve.

## 0.12.476

- A visit the villa had already closed while VESTA was stopped is no longer shown open on the tablet for about 20
  seconds when VESTA starts again: its card and its fault arrive closed at once, with no "(new)" pop-up.
- A visit answered on the tablet while VESTA was stopped now says where, like every other press: "Done in the Cockpit
  at 09:43 (Owner)" (or "on Telegram"), in every language.
- At each step of a visit the tablet's card (its name, pill and lines) now follows Telegram's message within about a
  second, instead of 10 to 12 seconds later.

## 0.12.475

- A visit someone closed on the villa's own Telegram message (Done) while VESTA was stopped is now closed in VESTA too
  as soon as VESTA starts again: one closed alert, "Done at 08:53 (Jm)", no new alert popping up on the tablet and
  nothing sent on Telegram. Alert #140 from this morning's drill closes by itself within 5 minutes of the update.
- The tablet's card no longer says "monitoring until" twice: its state line reads "New alert", the time stays on its
  pill. Telegram still reads "New alert, monitoring until 08:47".
- The villa's own line for a button pressed while VESTA is away says the time only, like VESTA: "Done on Telegram at
  08:53 (Jm)" (needs the updated visit package and a one-word change in the presence automation).

## 0.12.474

- Nothing changes in what VESTA does. Updates are prepared faster: the step that proved each test could fail is gone,
  and the shared rulebook is cut to your product decisions and the facts about the villa.

## 0.12.473

- A visit the villa ended while VESTA was stopped is recorded by VESTA when it starts again as one closed alert, with
  its story and the villa's own close time ("Cleared at 07:16"): VESTA no longer reopens it, sends or edits nothing on
  Telegram (the villa's messages stay as they are) and no longer rewrites the villa's record of it. The tablet shows
  it as one closed card, with the visit's photos.
- The tablet's card of an alert, when it shows the short story, now has every line Telegram has: "Alert sent (to: …)"
  and, on the step that sent it again, ": alert sent again (to: …)".

## 0.12.472

- A visit closed on the tablet (Done, Not a problem, or any other answer) goes straight to Closed, as one the villa
  closes; it no longer waits on the Watch list with no state.
- A fault about an automation watching a device that no longer answers reads the same whether that device is hidden
  or not: "The automation 'Server room person' watches 1 device that no longer answers: …".
- While a visit is open, its last line on Telegram reads "⚠️ New alert, monitoring until 06:40" (the time moves later
  at each new sign), in every language; the tablet's card says "monitoring until 06:40" beside its state.
- A lock opened by hand during a visit reads "Test lock opened at the lock, 06:35".

## 0.12.471

- Every alert's Status, on Telegram and on the tablet, gives each line its time alone when it happened on the alert's
  own day ("Alert sent 05:14, 8th time in 7 days (to: Owner & FM)", "Cleared at 05:23: …"), and the day without the
  year for a line of another day ("Reminder sent 08/11 09:20 (to: FM)"). Alerts already open read the same way at
  their next update.
- A visit's alert sent again for a stronger step is said on that step's own line: "Test door opened, 05:14: alert
  sent again (to: Owner & FM)", in every language; there is no separate "Stronger signal sent" line any more.
- A visit's motion line now ends at the detection that opened the visit: "Seen at Test motion, 05:13–05:14".
- On the tablet, a visit's card takes the name of its strongest step (for example "Test lock") while its words change,
  no longer only at the next step.

## 0.12.470

- Nothing changes in VESTA. Updates reach the store faster: fewer checks are repeated on the developer's computer
  before an update is sent, and the store's build still runs every check before it offers the update.

## 0.12.469

- When VESTA closes an alert (a visit drill that ended, a door locked again), the tablet's card now goes to Closed as
  soon as the closed message arrives. Before, for about ten seconds, the card stayed under Open issues saying
  "Cleared on …" with its Done and Open Ticket buttons.
- A visit VESTA takes over after a restart now shows, on the tablet's card, the time the villa first sent it (the time
  of "Alert sent" on Telegram), not the time VESTA took it over.

## 0.12.468

- A visit's photo sheet on Telegram is now wide instead of tall, each photo with its camera and time written on it:
  Telegram no longer cuts off the names of the last row. It shows at most 6 photos (the setting's highest value is
  now 6); the tablet's card still shows every one.

## 0.12.467

After the visit drill of 7 November (#132):
- When VESTA comes back during a visit the villa was handling alone, it no longer sends the alert again for a step
  the villa already announced: it takes over the villa's message silently. A step that comes after VESTA has taken
  the visit over still rings when it is stronger.

## 0.12.466

After the first visit drills on the villa (6 November, #127 to #129):
- Every step of a visit is told to the villa as taken, a lock locked again too: the villa no longer takes the visit
  back a minute later and writes its own words over VESTA's card.
- VESTA back after a restart takes over the villa's own card in place (number, photo sheet, story, buttons) and
  removes the villa's reply messages under it: one message per chat. It no longer rings the door a second time when
  the villa already did.
- A card someone deleted in a chat is sent again once, never pointed at; the close no longer posts a new message: the
  card itself says "Cleared on …", its photo sheet kept.
- The Status is in time order, and "Alert sent" says when the villa sent the alert, not when VESTA took it over.
- A lock opened from the app by no known person says "opened from the app", never "(?)".
- "Stronger signal sent" is a line of the Status; the card's state stays "New alert" (on Telegram and the tablet).
- The tablet: each step's notification is taken by the visit's card (no second notification), the card is named after
  the strongest step's device (the lock, the door), and a closed visit goes straight to Closed (with VESTA (dev2)
  2.496.733 or later).

## 0.12.465

Prepares the villa's side of "one visit, one story"; nothing changes until the presence automation is updated
(announced before it is saved):
- The reminder delay is one value: when the villa has its "VESTA reminder after" setting, the VESTA Agent page shows
  it in Limits › Skill settings (alert-desk, "reask minutes") and saving it there changes the villa's setting.
- A press on the villa's own buttons of a visit is answered by the villa only: no more "Unknown button." beside it.
- A room's sound (the server and storage rooms) adds "Sound heard in the Server Room at 18:40" to a visit already
  open; on its own it never raises an alert, and it never counts toward offering the siren.
- A test visit (a drill) is marked "TEST" and never offers the siren.

## 0.12.464

What you will see, once the villa's presence automation sends a visit step by step (its next update, announced
before it is saved); until then nothing changes:
- One visit is ONE alert with one number and one message per chat, updated as it goes: "Seen at Parking → Entrance
  Left → Waterwall Buddha → Main House Door, 18:34–18:35", "Outdoor entrance Lock opened at the lock (not from the
  app), 18:35, locked again 18:36", "Someone is inside (Living Room) at 18:36", "Person seen in the Server Room at
  18:40", and "Same time as the last 4 evenings (18:18–18:33)" when it came at about this time on 3 days of the week.
  No "Still-there" lines and no "Cleared" in the middle.
- Its picture is one sheet of every camera of the visit, labelled with the camera and the time, replaced in place.
- A stronger step (a lock or a door after a camera) sends the message again, so the phone rings.
- A reminder says what changed: "No answer after 15min. Someone went inside at 18:36. Was this visit expected?"
- The siren question is a reply to the visit's message in the owner's chat, with no separate camera photos; the
  Status says "Siren offered to the Owner 18:35", then how it ended. It still needs the owner's Approve.
- The visit ends once: "Cleared on …: no further signal for 30min.", or "Expected: Jim came home at 18:40." when a
  resident comes home (the siren question is then withdrawn).
- Also fixed now: an alert's message no longer gets lost when its reminder replaced it and the all-clear came after;
  an alert that comes back counts its own alerts from its return.
- The update asks for one new access: reading the villa's media folder (read only), where the camera photos are.

## 0.12.463

What you will see:
- An alert that comes again several times in a row shows ONE line in its Status, with its count and its latest time,
  on Telegram and on the tablet's card: "Still-there alert sent 06/11/2026 18:35, 3 times (to: Owner & FM)", never
  the same line three times. The ticket's story in the Cockpit shows it once too. Alerts open now read this way as
  soon as the app has restarted with this update.
- "Still there: N times since …" counts the alerts that came: 5 alerts say 5 times. It said one more.

## 0.12.462

What you will see:
- Open Ticket pressed on Telegram is said as such in every chat: "Ticket opened on Telegram on 05/11/2026 16:28
  (Wayan)." in each chat's language. It said "Ticket opened in the Cockpit". Open Ticket on the tablet still says "in
  the Cockpit".

## 0.12.461

What you will see:
- An alert's buttons on Telegram are in the tablet's order: Done · Not a problem · Open Ticket · Need help. Open Ticket
  is new on Telegram, its label in each chat's language ("Ouvrir un ticket", "Buka tiket" …).
- Open Ticket pressed on Telegram does what the tablet's Open Ticket does: the alert's fault becomes a ticket in
  progress in the Cockpit ("Opened by" the person who pressed), its reminders stop, and every chat's Status says
  "Ticket opened in the Cockpit on … (name)". The message keeps Done and Need help; Not a problem and Open Ticket go.
  An alert taken on in the Cockpit now keeps Done and Need help on Telegram too.
- If the VESTA Kiosk cannot be reached, the message says "The VESTA Kiosk cannot be reached: open the ticket on the
  tablet." and keeps its buttons; nothing else changes.

## 0.12.460

What you will see:
- Every date VESTA writes is in the app's one format, "04/11/2026 08:56" (a day alone "04/11/2026"), never "4 Nov,
  08:56": in Telegram messages and their status lines, in the tablet's notifications and reports, and on the reports'
  and investigations' pages (a report's dates, "Generated", a chart's points, an investigation's log). Messages already
  sent keep their words.

## 0.12.459

What you will see:
- An alert reopened in the Cockpit is told in every chat that read its close. The owner's group kept "Done on …
  Watch 4h." under "(existing)", reading as ended an alert that was open again, while only the facility manager's
  chat said "Reopen request sent …"; that line is now under the Done in the owner's group too.

## 0.12.458

What you will see:
- A fault closed after it was fixed is no longer reopened by readings from before the fix. A device that kept dropping
  and reconnecting, fixed and pressed Done, was "Fault still there after the close" at the next 5-minute check (the
  3 days counted still held the old drops), and again at every check for 3 days; it now reopens only if it drops again
  after the close. A pump fixed and pressed Done during the day is no longer "still there" because the night judged
  that same day, most of it from before the fix: the next whole day answers it, and the Cockpit's "VESTA confirms by"
  names the night that judges that day.
- The 5-minute check's messages give their time as every Status line does: "Example Villa, devices offline on
  05/11/2026 09:13." (also "devices missing on …" and "batteries on …"), no longer "on 5 Nov, 09:13".

## 0.12.457

What you will see:
- A device that keeps dropping and reconnecting stays a fault after the night check that found it: in a villa ahead of
  UTC, the 5-minute check just after midnight counted none of the last day's drops, closed the fault minutes after the
  night check opened it, and the next night opened it again "(2nd time in 7 days)".
- The night check's message says a close made on Telegram or on the tablet in the chat's language: "Terminé sur
  Telegram le … (JM)." in a French chat, no longer "Done on Telegram on … (JM)." in English.
- Done then Reopen pressed in the Cockpit while VESTA was restarting: the facility manager's chat and the tablet's
  alert card keep the "Done in the Cockpit on … (Luc). Watch 4h" line above "Reopened in the Cockpit …", as when the
  two are pressed apart.
- "No action needed" pressed in the Cockpit is said as such in every chat and on the tablet's alert card: "✅ No action
  needed in the Cockpit on … (Owner). Watch 4h.", as the Kiosk's own card says it, no longer "Done in the Cockpit". It
  is still checked again, as a Done is.

## 0.12.456

What you will see:
- Done or "Not a problem" pressed in the Cockpit is said as a Telegram press is, in every chat and on the tablet's alert
  card: "✅ Done in the Cockpit on … (Luc). Watch 4h." under "(watch)", no longer "(closed)" with no watch. The problem
  back within that time reopens the same alert number, even when it comes back minutes after the close.
- "Not a problem" pressed in the Cockpit on a person's ticket with a Need help alert open says "Not a problem in the
  Cockpit on … (JM)." and VESTA does not check it again; it said "Done in the Cockpit" and checked it.
- Need help pressed on Telegram or the tablet is said once: "🆘 Need help on … (Luc): Owner is asked to act.", no longer
  also a "- 🆘 Need help on … (Luc)" line above it. Once something follows, the press keeps its own line.
- "Fault still there after the close" names the person and the time of their close: "Done in the Cockpit on 04/11/2026
  23:45 (JM), but still there: Pump weak. Please look again.", no longer the time of the check and no name. VESTA's wait
  before it looks again counts from that close.
- The night check's Telegram message says when a person closes one of its faults ("Done in the Cockpit on … (JM)." under
  Status), before any "Still-there alert sent …" that follows.

## 0.12.455

What you will see:
- The tablet's alert card keeps every line when the villa's own automation reports a problem over after the watch
  ended: the "- Not a problem on … (Jm). Watch 1h" line no longer disappears.
- The night check's Telegram message says when a battery changes step during the day ("Status: Now: Gate lock battery
  at 17%: replace within the week."), not only at the next night.
- A fault that is not about a device being offline ends with the true reason: a device hidden since says it is hidden,
  one added to "Asleep between reports" says it sleeps, and a quiet sensor that goes offline is followed by its offline
  fault. None of them reads "Cleared: … no longer sees it" any more, and a battery of a hidden device no longer promises
  "Next check: within 5min" all day.
- The tablet's alert card is in English, whichever chat was drawn last: a French chat's "Rappel envoyé …" no longer
  replaces the English lines; the French stays on the card as its French version.
- Every fault's words follow what the 5-minute check finds (a reconnect count, the devices an integration takes down),
  not only after the next night; a running time such as "for 1d 2h" alone never rewrites it.
- An alert's Status keeps its close in its own words once something follows it: "- Not a problem in the Cockpit on …
  (Luc)" or "- Cleared on … Watch 1h", in each chat's language, never "- Closing note sent …".
- The Cockpit card of an automation watching a hidden device ends with its own words: "Closed: the automation '…' no
  longer exists in the villa's system." when the automation is deleted, "Cleared: back online." when its devices answer
  again.

## 0.12.454

What you will see:
- A Cockpit card about an automation watching a hidden device takes its new words within 5 minutes of the update
  ("… that no longer answers: … (offline)."), not only after the next night check.

## 0.12.453

What you will see:
- An alert closed with "Not a problem" (or Done) keeps that close as its last line when the villa's own automation
  reports the problem over later: it no longer becomes "Cleared on … Watch 1h" (#118).
- A close is told once: no "- Closing note sent …" line above the close, nor twice. When the watch ends, the card
  reads the alert, the press, then "✅ Closed on …: it did not come back within 1h."
- Every chat ends an alert with the same last line, its watch included: the owner's group read "✅ Not a problem on …
  (Luc)." while the facility manager's chat read "… (Luc). Watch 1h."
- A button pressed on the tablet is said "on the tablet" on the fault's card in the Cockpit, never "on Telegram".

## 0.12.452

What you will see:
- The Cockpit card of an automation watching a hidden device now says why it is there: the device no longer answers
  ("… watches 1 device hidden in the villa's system that no longer answers: Tapo Server Room Person Detection
  (offline)."), and what to do first: bring it back online; only if a copy replaced it, point the automation at the copy.

## 0.12.451

What you will see:
- An alert closed with "Not a problem" on Telegram or the tablet says the press once, in its last line ("✅ Not a
  problem on 05/11/2026 00:19 (Jm). Watch 1h."), as Done does; it was also listed as a line above it.

## 0.12.450

What you will see:
- An alert closed by a person (Done or Not a problem) no longer gets a second, nameless message when its automation
  gives up later ("Still not clear after 30min: no longer tracking this incident"): that message becomes the alert's
  card again (its number, its priority, how it was closed).

## 0.12.449

What you will see:
- An alert's "Not a problem" pressed on the Cockpit's card is said so on Telegram, on the tablet's card and in its
  notice ("✅ Not a problem in the Cockpit on 04/11/2026 15:11 (Owner)."), never "Done in the Cockpit".
- Every alert on Telegram and on the tablet offers Done · Need help · Not a problem. "Not a problem" closes it with
  nothing done and VESTA does not raise it again while it lasts, as the Cockpit's does; its fault in the Cockpit says
  "Not a problem" too.

## 0.12.448

What you will see:
- In VESTA's conversation on the tablet, an answer's "Investigate this" and "No, thanks" no longer come back once one
  was pressed: the answer keeps its words, the buttons go, and what was chosen, by whom, is written under it, as on
  Telegram. Answers pressed before this version lose their buttons when VESTA starts.

## 0.12.447

What you will see:
- An intrusion while the villa is empty always brings the siren's Approve / Refuse, even with a typing mistake in
  VESTA's rules file (the request could be lost before).
- In a Telegram group, VESTA answers everyone, and reads their voice, in the group's language: a person with their own
  chat no longer gets their private chat's language in the group.
- Costs › AI runs: a step's "What it did" says in words what was read ("worked out from every binary sensor"), never
  the template's code.
- Knowledge › Device links: a device is under "Run-hours check off" whenever the night check does not compare its hours,
  with the reason on its line (lighting, a schedule used only by switched-off automations, no time blocks…). A linked
  helper deleted from the villa's system says "No longer in the villa's system", and the night check says so too.
- Knowledge › Device kinds: a device made a Motor by a link says "From its link", never "Found by name".
- Removing a link of a device no longer found reads "Schedule removed", on the page and in Page changes.
- The villa's "VESTA chats by priority" sensor (its package file) now also holds what "Follow the VESTA Agent skill"
  means, so an automation set to Follow reaches the right people with or without VESTA running.

## 0.12.446

What you will see:
- Knowledge › Device links reads first: one line per device saying what VESTA uses for its Schedule, Normal power and
  Run hours (the helper's name, then "Found by name" or "Set by you", or a dash), each column with its own (i).
- The drop-downs open for one device only, on its Set or Change button; Done closes them.
- The devices whose run-hours check is off come first, under "Run-hours check off"; the others are folded under
  "Schedule linked"; a device the villa no longer has is last, under "No longer found".
- Plainer words here and in Device kinds: "Found by name" (was Guessed), "Set by you" (was Chosen here), "Use the one
  found" (was Back to the guess), a dash (was None linked).

## 0.12.445

What you will see:
- Rules › People: a role pill that would not fit on one line (a phone's narrow column) says "FM" instead of
  "Facility Manager"; where it fits, the full words stay.

## 0.12.444

What you will see:
- Nothing changes in how VESTA works. Its notes now say the tablet's "Maintenance mode" switch is in Advanced
  Settings › Villa, where the tablet now shows it.

## 0.12.443

What you will see:
- A chat added in the VESTA Kiosk, or a chat's language changed there, is taken up within a few minutes even while
  VESTA's rules file has a typing slip in it. Before, VESTA kept its old lists until the slip was fixed: the new chat's
  presses were answered "This chat is not on the villa's lists", while VESTA's People card already showed it.
- Nothing else changes on screen.

## 0.12.442

What you will see:
- VESTA's page, Rules › People: each chat shows its name, its role and its language, read only. The Telegram id column
  and the language menu are gone: who gets the messages and each chat's language are both set in the VESTA Kiosk,
  under Settings › Messages › Who gets the messages, with a language beside each chat (VESTA Kiosk 2.496.673 or later).
- policy.yaml holds no chat languages any more. The page's next save takes out the old `languages:` and People rows.
- A language set before on VESTA's page is not carried over: every chat reads English until its language is set in the
  Kiosk. Your three chats were all English, so nothing changes for you.
- Copy this setup now says "Who gets the messages, and each chat's language" stay with the villa.

## 0.12.441

What you will see:
- Someone writing to VESTA from a Telegram chat that is not on the villa's lists now reads: "This chat is not on the
  villa's lists. Ask the owner to add it in the VESTA Kiosk (Settings › Messages › Who gets the messages)." It no
  longer says "You are not registered with the VESTA Agent" or shows their Telegram id. A button pressed there shows
  the same words.
- On the VESTA Agent page, Copy this setup now says each chat's language stays with the villa (it named People and
  their Telegram ids, which are the Kiosk's lists now), and the rule "no approval when a registered person asks" reads
  "no approval when someone on the villa's lists asks". The app's Documentation tab describes the Kiosk's lists.
- Nothing else on screen: the rest is how VESTA is built inside (who is who in one place, the lists' format agreed with
  the VESTA Kiosk in writing, the device list keeping the chats apart from the villa's people).

## 0.12.440

What you will see:
- The same as 0.12.439, which was never offered: its build check still expected the old People rows in a new
  install's settings file.

## 0.12.439

What you will see:
- Who gets VESTA's messages, and who may press their buttons, is set in one place: the VESTA Kiosk (Settings ›
  Messages › Who gets the messages). Each Telegram chat in the owner's list or the facility manager's list gets that
  role's messages and may approve what that role may approve; everyone in a listed group acts with the group's role.
- On the VESTA Agent page, Rules › People now shows those lists, read only: each chat's name, Telegram id and role. The
  Language menu beside each chat is the one thing set there. Your languages are kept as they were.
- A chat only in the old People list, and no longer in the Kiosk's lists, gets nothing from VESTA and cannot approve.
- Until the Kiosk's lists name a Telegram chat, the People card says so, and VESTA answers nobody and sends nothing
  (the villa's own alerts are not affected).
- The next save on the Rules page tidies the file: the old People rows go, each chat's language stays.

## 0.12.438

What you will see:
- An answer VESTA gives on the tablet while the tablet's app is restarting is no longer lost: it appears within
  about 5 minutes, even if VESTA restarts meanwhile. An earlier answer edited after a restart keeps its pictures.
- After a power cut, a fault closed in the Cockpit reaches Telegram at VESTA's first round, not 5 minutes later.
- Nothing else changes on screen: VESTA prepares each answer in one place, a guest's included, and records "taken" in
  an alert's story where it records "cleared".

## 0.12.437

What you will see:
- Everything 0.12.436 says (it was not published: a check failed), and:
- An approval request always reaches a chat where it can be approved, even when the villa's list of who gets the
  messages names only chats your People list does not give that right.
- VESTA reads the villa's lists as soon as it starts, not 5 minutes later.

## 0.12.436

What you will see:
- VESTA sends its alerts, reminders and reports to the chats of the villa's lists of who gets the messages (the VESTA
  Kiosk: Advanced Settings › Messages › Who gets the messages), the same chats the villa's own alerts go to. A change
  there reaches VESTA within 5 minutes. A role with no Telegram chat in its list still goes to the chats your People
  list gives that role. Who may approve, and each chat's language, are still set in People.

## 0.12.435

What you will see:
- An approval request shown only on the tablet loses its Approve button once it is decided or expired, even when VESTA
  restarted while it waited. Before, a restart left the button on the tablet.
- After a restart, each open alert's card on the tablet is sent again exactly as VESTA last told it.
- In the Cockpit, every press reaches VESTA once, in the order it was made. A Done followed by Reopen before VESTA's
  next read now counts as both: the alert is closed, then opened again and the Facility Manager asked. Before, neither
  was seen.
- A Done on your own ticket in the Cockpit closes its Need help alert once, instead of being handed over again at every
  read.

## 0.12.434

What you will see:
- The night check no longer says a scheduled device "ran shorter than expected" when every automation that uses its
  schedule is switched off. Switch one back on and the check starts again.
- When you answer a fault with "Not a problem while it lasts" on the tablet, VESTA does not raise it again for as long
  as the problem lasts. If the problem ends and comes back later, VESTA raises it as new.

## 0.12.433

What you will see:
- During an intrusion you keep the siren's Approve button when something moves indoors and neither known phone is home.
  Before, any movement indoors took it away, so an intruder walking past a motion sensor removed your button. The
  request says "while no known phone is home, with movement indoors": look at the camera first, it could be staff.
- The request is withdrawn only when a known phone comes home, and then says "someone came home". If VESTA cannot tell
  where the phones are, it treats someone as home and does not ask.
- The siren still never sounds without a person's press. Unanswered, expired, refused or withdrawn: nothing sounds.
  That is now the first of the rules every change to VESTA follows, and a test proves each of those cases.

## 0.12.432

What you will see:
- No more "AP … has been offline for over 8d" for a device that was gone for a few minutes. On 1 Nov at 00:29 the
  five access points dropped out for about 6 minutes; VESTA read them as offline for more than 8 days and raised a
  fault for each at once. The cause: each one's Restart button, which reads "unknown" until someone presses it, gave
  no reading in the days VESTA reads back, and counted as "offline since the start of the read". Now, when some of a
  device's parts gave a real reading, only those say when it went offline; a part that never reports (a button, an
  event) says nothing about it. A short drop is then under the night check's minimum and raises nothing, for every
  kind of device. A device truly dead for weeks, none of whose parts report, still reads "offline for over …".

## 0.12.431

What you will see:
- Nothing changes on Telegram or the tablet. VESTA's own checks now hold its test copy of the tablet to what the real
  tablet keeps of each message (its page, its language, its buttons, its texts cut at their limits), from the same
  examples the tablet is tested with. A message that passes VESTA's checks is now one the tablet shows exactly as
  checked.

## 0.12.430

What you will see:
- A fault now closes with the same sentence whichever check notices first, the 5-minute check or the 02:00 night
  check. A device you hid reads "Closed: this device is hidden in the villa's system, and hidden devices are not
  watched." at night too, a device you set asleep "Closed: this device sleeps between its reports …", a device deleted
  "Closed: this device no longer exists in the villa's system.", a device back "Cleared: back online.", one followed by
  an alert "Followed by alert #41-P2, which says when it is back.", one now missing "Followed by: … is missing from the
  villa's system …". The night check no longer says "Cleared: the nightly check no longer sees it" for any of these; it
  says it only when nothing else explains why the fault is gone (a battery that was changed, for example).
- During an intrusion, when VESTA cannot ask you for the siren (no siren chosen, or the request reached none of your
  chats), the "Intrusion suspected…" warning now goes to you AND the facility manager, every time. Before, with a siren
  chosen but the request unsendable, only you were told (the facility manager only if none of your chats took it). A
  chat listed for both of you gets it once.
- Nothing else changes about the siren: VESTA only ever asks you for it, never while someone is home, the camera
  pictures come before the question, a waiting request is withdrawn as soon as someone is home, and the siren stops by
  itself after its minutes.

## 0.12.429

What you will see:
- Everything in 0.12.428 (VESTA calls what it raises a fault; only Open Ticket in the Cockpit makes a ticket), now
  published: that release stopped before reaching the store because the Kiosk had just reworded one line of its
  agreement with VESTA ("Close, nothing done"). VESTA's copy now matches. Nothing else changes.

## 0.12.428

What you will see:
- VESTA now calls what it raises a fault, everywhere: in its messages, its answers, its settings page and its record of
  what it did. A fault goes to the Kiosk's Open issues; only a person pressing Open Ticket in the Cockpit makes it a
  ticket. VESTA never makes a ticket itself.
- The VESTA Agent page, AI tools: the switch reads "Raise a fault for the facility manager" (it read "Create a facility
  ticket"). A skill's offline test says "Messages or faults it would raise".
- The monthly report's figure reads "faults closed / raised", with "median N days to close" under it (it read "tasks
  closed"): it counts the faults VESTA raised and cleared in the month.
- Asked "what did you do last night?", VESTA speaks of the faults it raised or cleared, not tickets.
- Your saved instructions are brought up to date by themselves: the line that called a facility manager's job a
  ticket now says it is a fault, and that only a person makes it a ticket. A line you reworded yourself is left alone.

## 0.12.427

What you will see:
- Every row of the Limits tab now says in full what it controls, in a whole sentence: what it changes and when it
  applies. Rows that showed only a name ("routes.0.cooldown min", "limit usd", "schedule.0.timeout") or a half
  sentence ("…and longer than it by at least this") now read, for example, "How long after a tripped-sensor alert
  (a water leak, for one) a repeat on the same device is counted, not sent again." Each row reads on its own.
- The "How long records are kept" rows say what is kept: "How long report pages, alert copies and files VESTA saved
  are kept on the villa's disk before the nightly clean-up deletes them; skills put in the trash are deleted then too."
- A scheduled job's time row names the report it makes ("When the Facility Manager's daily digest runs").
- Nothing else changes: every value stays as it was.

## 0.12.426

What you will see:
- The night check's message tells its fault's story as an alert card does, with the date, in the chat's language:
  "Cleared on 20/10/2026 12:30: watched until 02:00.", "Closed on 21/10/2026 02:00: it did not come back.",
  "Back at 21/10/2026 02:00 (to: FM)", "Reopened in the Cockpit on 20/10/2026 13:00 (Owner)". A French chat reads
  "Statut: … Résolu le 20/10/2026 12:30: surveillé jusqu'à 02:00." The tablet keeps the English. Messages already
  sent keep their words until their next update.
- How often an alert came back is said one way everywhere, and in the chat's language: "Back at 16/10/2026 18:03, 2nd
  time in 7 days (to: FM)" (it read "Back at …, Back again: 2 times in 7 days"), and a fault's name "Pool leak (3rd
  time in 7 days)" in the Cockpit, the morning message and the reports (it read "(again: 3 times in 7 days)").
- A night-check fault closed while still there opens again after the alert desk's own wait ("clear" time in its
  settings), the one setting for both, no longer a copy of it.

## 0.12.425

What you will see:
- An automation is always named by its own name, in apostrophes, without its blueprint's prefix: "Retune 'Pool
  leak': it fires too often" in the weekly report's suggestions (it gave the automation's technical name), "Turn on
  the automation 'Pool leak'" in a request, "The automation 'Pool leak' watches 1 device hidden…" in a fault. A
  suggestion you already answered keeps your answer under its new name.
- The night check's faults say hours as durations, as the rest of the card does: "ran shorter than expected on
  Monday: 2h 18min against 4h scheduled" (it said "2.3h against 4.0h"), "1h 30min without any data", "scheduled 4h
  … and did not run". The steps of a question read "last 1h 30min" the same way.
- An alert closed because its automation is gone now says the automation "was renamed or deleted in the villa's
  system" (it spoke of an "entity ID"), in every language.

## 0.12.424

What you will see:
- Nothing changes on screen. VESTA and the tablet now check "since when a missing device left" against the same
  examples, so Telegram and the device's window on the tablet give the same moment.

## 0.12.423

What you will see:
- Costs › AI runs › Every run: a reply in a Telegram group now names the group with the same role words as everywhere
  else, "Owner and FM group" or "Owner group" (it read "fm and owner group").
- Nothing else changes on screen. What the tablet tells VESTA (devices asleep between reports, Maintenance, the villa
  empty sensor) is now kept by one shared piece, in the same files as before, and "on means empty" is said in one
  place for every report.

## 0.12.422

What you will see:
- A reply at the tablet no longer says 'private chat' on the Costs page.

## 0.12.421

What you will see:
- Knowledge: "Asleep between reports" and "Translations" are now two cards at the top of the tab, read without a tap.
  Under them, the tabs hold only "Device kinds" and "Device links".
- The page's tabs: a tab's name stays on one line on a phone ("Rules (file)" no longer breaks under "Rules"); the
  row of tabs scrolls sideways instead.
- Costs › AI runs › Every run, on a phone: every line of a run reads the same way, its name on the left and its value
  on the same line at the right: When, What, Brain · model, Skills, Tokens in / out, Cost. What's label and its chat
  sit at the right too.
- On a phone, a run's "N steps" (or "Whole question") button now sits after its Cost line, at the right, and opens
  the steps under it as before.
- The question a run answered is shown once, in its steps, no longer repeated on the run's line.
- A device missing from the villa's system now says since when it really left ("missing from the villa's system
  since 31/10/2026 00:19"), read from the villa's history, not the moment VESTA first looked. A missing fault already
  open is corrected at the next check, without a new message.

## 0.12.420

What you will see:
- A device that disappears from the villa's system altogether (its hub stops sharing it, it is deleted) is now a
  fault: "Entrance Lock is missing from the villa's system since 31/10/2026 00:19." What to do: "Re-pair it, or press
  Done if it was removed on purpose." When automations still name it, the fault says which ones ("Still named in
  automation 'Critical watchdog': remove it there.").
- A critical device that goes missing is found within 5 minutes and the facility manager gets a P2 message at once;
  any other device is found by the night check, as a P3 fault.
- A device that only could not be read is never called missing.
- Its other faults (offline, battery) now say "Followed by: … is missing from the villa's system …" instead of closing
  as if the device no longer mattered.
- Done on the missing fault: VESTA forgets the device and never raises it again. When the device comes back, its
  fault closes: "Cleared: back in the villa's system."
- Devices removed before this update are not raised: only the ones that go missing from now on.
- On a phone, typing in a device list's search box no longer closes it.

## 0.12.419

What you will see:
- The siren's approval request names the devices as the villa's system names them ("Drive Motion, Entrance Lock"),
  never their codes.
- When a camera can show the place (the camera an alert names, or one in the same room or area as a sensor that
  tripped), its picture arrives in your chat just before the siren's request, and the request then says "Look at the
  camera picture above first." With no picture, the request no longer mentions one.
- When someone comes home: the villa's "empty" sensor is read again just before the siren is asked; someone is in
  the villa, it is not asked. A request already waiting is withdrawn as soon as the villa is no longer empty, its
  buttons gone and its message saying "Withdrawn on 31/10/2026 00:19: the villa is no longer empty. Nothing was done."; an
  Approve pressed after that sounds nothing.
- The siren is always the owner's to approve, whatever the rules for switches say: also when it is reached through
  the plug it is on, or a scene that turns it on.

## 0.12.418

What you will see:
- A guest asking VESTA on the tablet is now answered only from what the guest's tablet shows: no people, no motion or
  door sensors, no cameras, nothing from a group of devices the guest's map hides, and not the villa's status (offline
  devices, open alerts, locks). A question about something hidden gets "not something I can tell you". On VESTA's
  page, Rules › AI tools › Tools by role now fills the Guest column with what a guest's VESTA may use; the old line
  "a guest gets no answer at all for now" is gone.
- The Facility Manager has one name everywhere: "Facility Manager" in VESTA's messages and in an alert's history
  ("Ticket opened in the Cockpit on … (Facility Manager)"), "FM" only on an alert card where space is tight. Steps
  saved earlier as "Facility manager" read the new way too.
- A device's running time on a report's chart says "ran 1h 30min" instead of "ran 90min", and the chat reset choice
  says "After 8h of silence".

## 0.12.417

What you will see:
- A button pressed or a question sent on Telegram while VESTA was restarting (an update takes about 20s) is now acted
  on when VESTA is back, once, in the order they were sent: a Done pressed then takes the buttons off the alert, a
  question gets its answer. A press or a question older than 15min (VESTA's Limits tab, telegram.catch_up_minutes) is
  not acted on; VESTA replies to it with one line instead, for example "VESTA was restarting when you pressed Done on
  #93-P1; press it again."
- When Telegram asks VESTA to slow down for a few seconds, or does not answer for a moment, the message is sent again
  instead of being lost: an answer with several pictures, or a long reply in parts, now arrives whole, each part once.
  How long VESTA waits for Telegram is on VESTA's Limits tab (telegram.retry_wait_max_s, 30s; telegram.retry_pause_s,
  2s).

## 0.12.416

What you will see:
- A job set for day 29, 30 or 31 of each month now runs on the month's last day when the month is shorter (a report
  set for the 31st comes on 30 November and on 28 February), and the job's line on VESTA's page says so.
- A job set just before midnight (23:45, say) that VESTA missed during an update or a restart now still runs after
  midnight, within the usual catch-up time, instead of being lost for the day.

## 0.12.415

What you will see:
- Maintenance mode now holds every new problem below P1, not only the villa's alerts: a device that goes offline, a
  battery or a night check finding no longer sends the facility manager a message or opens a fault while it is on.
  What was already open carries on as before. A problem still there when you turn maintenance mode off is taken up at
  the next check (within a few minutes for a device offline, at the night check for the rest); one gone meanwhile is
  never sent afterwards.
- VESTA now asks the VESTA Kiosk which sensor says the villa is empty: the one picked in Settings › Villa, the same
  one the presence tile follows. The siren request, "electricity while the villa is empty" and VESTA's answer to "is
  the villa empty?" all read it. ⚠️ Pick it in the Kiosk's Settings › Villa if the presence tile shows nothing: until
  one is picked VESTA cannot tell whether the villa is empty, and the siren is never offered.

## 0.12.414

What you will see:
- Need help or Done pressed on a card on the tablet now reaches Telegram within seconds, not up to 10 minutes later:
  Need help asks the owner at once, and Done takes the buttons off the alert. The regular check every few minutes
  stays as a backup.
- Nothing changes on the page: Device kinds and Device links save, undo and count from the next run as before. Under
  the hood, the Knowledge tab's choices now go through one shared path, so a choice added there later is checked,
  undoable and read by the night check without being wired by hand.

## 0.12.413

What you will see:
- A new Knowledge tab on VESTA's page, beside Rules. Device kinds, Asleep between reports and Forget Translations move
  there, so Rules now shows only what policy.yaml holds.
- New Knowledge › Device links: for each device, choose its schedule, its normal power and its run-hours helper from
  the villa's helpers, by name, or switch one off with None. "Back to the guess" undoes a choice; the next night check
  uses it. A device with no schedule linked says so: "No schedule linked: the run-hours check is off for it".

## 0.12.412

What you will see:
- Rules › Device kinds: the (i) is now short titled sections: which devices are listed (every device that measures
  its own power or energy, the number on this villa), what each kind changes, as a list, where the kind comes from,
  how to correct it. The card itself also says how many devices it lists, and why.

## 0.12.411

What you will see:
- VESTA can read an integration's state and its reason, for example "the ZBT-2 radio: setup_retry, The
  device is not plugged in", never its settings, options or diagnostics. On this villa, switch it on in VESTA's page ›
  Rules › AI tools: tick "ha_get_integration" (a new villa has it on).

## 0.12.410

What you will see:
- The reports say where each Done was given: "Done on Telegram (JM)", "Done on the tablet (JM)" or "Done in the
  Cockpit (JM)", never "Done (Closed in the Cockpit)".
- A press on the tablet's alert notice is noted as made on the tablet, not on Telegram.
- When a fault done on Telegram is still there afterwards, the Facility Manager reads "Done on Telegram on …, but
  still there", no longer "Closed in the Cockpit".
- A Done in the Cockpit (now work done, with the VESTA tablet app 2.496.617) is taken as the person's Done, re-checked
  as before, and counted once in Recent work.

## 0.12.409

What you will see:
- Need help pressed on a card in the tablet's Cockpit reaches the Owner on Telegram, exactly like the Telegram button
  (within the next 5min check).
- On a card with no alert (a night-check finding, a ticket someone opened), Need help gives the Owner an alert with
  Done and Need help: its Done on Telegram closes that finding or ticket, and Done in the Cockpit closes the alert.
- Telegram says "Done in the Cockpit on … (JM)" where it said "Closed in the Cockpit".

## 0.12.408

What you will see:
- VESTA's check every 5min still took 42.4s after the last update: each question it asked the villa's system opened
  a new connection first (three exchanges for one answer), and each battery's and each level's figures were asked
  for one device at a time. Now one connection serves the whole check, and those figures are asked for all devices
  at once.
- The Agent's log now says, after each skill's time, what it asked the villa's system for ("recheck.py took 6.1 s
  (12 ha_get_history, 3 ha_get_state)"), so a slow check shows why.

## 0.12.407

What you will see:
- VESTA's check of every open problem, every 5min, no longer re-reads each offline device's last week one device at a
  time: it took 41.9s, then 89.6s this afternoon, and should now take a few seconds. Everything else that reads a
  device's past (the night check, the reports, VESTA's answers) asks for all the devices at once, so it is faster too.
- Every alert VESTA follows now shows on the tablet as on Telegram, with its message and Done / Need help, even when
  the tablet missed it (its app restarting, or VESTA started while it was down): VESTA sends it again within a few
  minutes.
- A short spoken answer ("D'accord.") is said in the language you asked in, no longer by the English voice. With
  `languages: [en, fr]` in the villa-concierge skill's villa.voice.yaml, VESTA only ever tells your languages apart
  among those.

## 0.12.406

What you will see:
- A question to VESTA, spoken or typed, no longer waits about 40s on the check of the villa's status that comes before
  every answer while devices are offline: the check no longer reads back since when each one is offline, which its
  lines never said. "Turn on the gym light" took 48s; it should now take about 15s.

## 0.12.405

What you will see:
- A question spoken to VESTA is answered about 2s sooner: the check of the villa's status that comes before every answer
  now runs while Whisper writes out your words, not after.
- The VESTA Agent's log has one line per spoken question with each step's time, from your recording reaching VESTA to
  its voice being ready, and one line per AI run with how long the AI took to start and to reply.

## 0.12.404

What you will see:
- A short spoken answer in French ("J'ai éteint la lumière…") is said by the French voice, no longer by the English
  one. Its few common words were Spanish too, and VESTA fell back to English; French words like "j'ai" and the accents
  now decide. Short Spanish and Italian answers are told apart the same way.

## 0.12.403

What you will see:
- A spoken answer in French, German, Spanish, Italian, Dutch, Indonesian, Chinese or Korean is said in its own Piper
  voice with nothing to set up: the villa-concierge skill now comes with one voice for each. A villa.voice.yaml
  `voices:` line still chooses another voice for a language. Japanese has no Piper voice, so a Japanese answer stays
  in words and says so.

## 0.12.402

What you will see:
- Done or Need help pressed on the tablet and on Telegram at the same moment is handled once: the second press is told
  the alert is already handled, never carried out twice. A press on the tablet after one chat's copy was already
  settled is still carried out.
- An alert handed over during a restart is never taken in a second time, however long the catch-up looks back.
- A step sent to no one (an alert that went to the daily digest), when its card is redrawn in another chat's language,
  now reads "(to: digest)" as everywhere else, never "(to: nobody)".

## 0.12.401

What you will see:
- Nothing changes on screen. A spoken answer now keeps to its time limit as a whole (it could take about twice the
  setting), and each one leaves a record of whether it was spoken and why not.

## 0.12.400

What you will see:
- An alert the villa hands to VESTA while VESTA is restarting (an update) is no longer lost: when VESTA starts, it
  takes in every alert handed over while it was not listening, and the villa's plain message gets VESTA's numbered
  card and its buttons as any other.
- A new alert's card on the tablet tells its first steps at once ("Alert sent …"), not at the next check minutes later.
- A spoken answer whose language could not be told stays in words ("This answer could not be spoken."): never read by
  another language's voice.
- /investigate of a fan that shares its power reading with a light counts the fan's runs only while it ran alone, as
  the night check does.
- Rules › Device kinds: its (i) now says in full what the section is for: what VESTA does with each kind of device,
  why it matters, where the kind comes from, and how to correct it.

## 0.12.399

What you will see:
- Rules › Device kinds: a device's kind now comes from what the villa's system says it is made of (a light, a fan, a
  climate unit, a switch shown as one of them), in any language, before its name. Its parts show beside its name
  ("light + fan") and the row says "From the villa's system" instead of "Guessed". Your choices stay as they are.
- A wall switch with a light and a fan measured by one power reading: the night check now judges the fan by its own
  on and off (how long and how often it runs), and its running power only in the hours the light was off. The light
  counts in the energy figures only. The reports leave such a fan out of their running-power charts.
- A VMC is a fan: its name no longer makes it a light.

## 0.12.398

What you will see:
- A spoken answer in Chinese, Japanese, Korean or Indonesian is now recognised too, so it is said by the voice named
  for it in villa.voice.yaml (or stays in words and says why), never read by the English voice. Every language a
  person may be given on this page is now recognised.

## 0.12.397

What you will see:
- VESTA says each spoken answer in its own language: an answer in French is said by a French voice, never read by
  the English one. Name the voice for each extra language on this page: Skills › villa-concierge › villa.voice.yaml,
  for example `voices:` then `  fr: fr_FR-siwis-medium`. The voice assistant settings' own voice keeps saying their
  language.
- An answer in a language with no voice named stays in words and says "This answer could not be spoken in French:
  the villa has no French voice".

## 0.12.396

What you will see (with VESTA (dev2) 2.496.600):
- Ask VESTA by holding the microphone on the tablet: VESTA writes its answer, then says it aloud in the villa's own
  voice (the text-to-speech chosen in the villa's voice assistant settings). A typed question is answered in words
  only, as before.
- If the voice assistant settings name no text-to-speech, the answer stays in words and says "Spoken answers need the
  villa's voice to be installed."; if the voice fails, it says "This answer could not be spoken."

## 0.12.395

What you will see:
- "/whoami" on the facility manager's tablet ends "VESTA answers you as Facility Manager." (it said "fm"); the owner's
  says "Owner".
- When VESTA starts, an open alert's card on the tablet is drawn from the copy that tells the most steps, never from
  an older copy that listed one person's steps only.

## 0.12.394

What you will see (with VESTA (dev2) 2.496.598):
- On the tablet, "/help", "/status", "/whoami" or "/ask" alone are answered at once ("VESTA has no /help command.
  Write your question in your own words.", "You are Owner at the tablet; VESTA answers you as owner.", "Write your
  question after /ask."), instead of the dots for 10min then "No answer came". Telegram is unchanged: there, such a
  command may be meant for the villa's automations or another bot.
- An alert's card on the tablet lists every step, whoever it was sent to. Before, once VESTA chased the owner, the
  card kept the owner's line only and lost the facility manager's alert and reminder.
- An alert still open with no step since 28/10 (like #83) gets its full card on the tablet when VESTA starts: its
  "To:", "What to do" and Status, as on Telegram.
- Dates in VESTA's messages and on the tablet are now one format from one place: "24/10/2026 19:05".
- A VESTA Agent release copies the rules it shares with the tablet's app by itself (one release had waited a day on a
  copy made by hand).

## 0.12.393

What you will see (with VESTA (dev2) 2.496.597):
- A question spoken on the tablet (hold the VESTA button left of the robot) is written out by the villa's own Whisper,
  as a Telegram voice note is, and answered in the tablet's conversation. The words heard replace "Spoken question" on
  your line. This works with Telegram switched off too.
- When the words cannot be made out, VESTA says so in the conversation, as on Telegram.

## 0.12.392

What you will see (with VESTA (dev2) 2.496.595):
- VESTA follows the tablet's new "Maintenance mode" switch (Advanced Settings › System): while it is on, only urgent
  (P1) alerts are taken up. The hidden setting in the villa's system is no longer read.

## 0.12.391

What you will see (with VESTA (dev2) 2.496.594):
- Nothing new on screen: the shared rules copied from the tablet (every villa message reporting a problem is handed
  to VESTA).

## 0.12.390

What you will see (with VESTA (dev2) 2.496.593):
- Nothing new on screen: VESTA reads the tablet's updated agreement (a request answered or expired is listed under
  Closed on the tablet).

## 0.12.388

What you will see (with VESTA (dev2) 2.496.591):
- Nothing new on screen: VESTA stops sending a detail the tablet no longer reads (which of an alert's buttons closes
  it). The tablet shows an alert with an open ticket as one card with Done · Need help.

## 0.12.387

What you will see (with VESTA (dev2) 2.496.590):
- On the tablet, VESTA's bubble shows three moving dots while it answers or prepares something you asked for (a
  report), as on Telegram's "typing…".

## 0.12.386

What you will see (with VESTA (dev2) 2.496.588):
- On the tablet, an open issue's VESTA card shows Need help only: the issue's own Close does what Done does.

## 0.12.385

What you will see (needs VESTA (dev2) 2.496.587):
- VESTA's buttons work on the tablet as on Telegram: Approve / Refuse, Done / Need help on an alert, VESTA's offers and
  Continue. A press there does exactly what the same press does on Telegram, and every copy says who decided.
- With no Telegram chat that may approve it, a request no longer fails: it waits on the tablet as a notification with
  Approve / Refuse, for the owner or the facility manager signed in there, until it expires.
- An approval request reads more plainly, on Telegram too: "Turn on Indoor Top?", then "Asked by JM.", and "Waiting for
  the owner or the facility manager to approve: the buttons work for 15min from 29/10/2026 13:43."

## 0.12.384

What you will see:
- An action asked on the tablet that "the owner or the facility manager approves" (Allowed actions) now sends its
  Approve / Refuse request to the facility manager's Telegram chat too, not only to yours. The first press decides; the
  other copy then says who decided. One only the owner may approve still goes to you alone. A request asked in a
  Telegram chat is unchanged: it is shown in that chat.

## 0.12.383

What you will see:
- When you ask VESTA for an action on the tablet and the Approve / Refuse request goes to Telegram, VESTA's answer on the
  tablet now changes in place once it is decided: under "I've asked…", a Status line says "Approved on 29/10/2026 13:17
  (JM). Turned on Indoor Top." (or refused, expired, not done). One message, no second one.
- The same on Telegram when a facility manager asks for an action only the owner may approve: their chat's answer says
  what became of it.

## 0.12.382

What you will see:
- On the tablet, the owner and the facility manager are recognised as themselves when VESTA acts: an action your Rules
  let VESTA do at once when you ask is done at once from the tablet too, as from your Telegram chat, instead of
  becoming an Approve / Refuse request on Telegram. A guest still gets answers only.
- Nothing else changes on Telegram: VESTA's buttons and messages work as before (the way they are handled inside VESTA
  was reorganised, ready for the tablet's buttons).

## 0.12.381

What you will see:
- VESTA's log names a question asked on the tablet as the tablet's, no longer as a Telegram message.

## 0.12.380

What you will see (needs VESTA (dev2) 2.496.582 or later):
- Questions typed in Cockpit › Messages › VESTA on the tablet are answered there, by the profile signed in: the owner
  and the facility manager with their usual rights, a guest with answers only (VESTA takes no action and asks for no
  approval for a guest). Each profile is its own conversation, apart from every Telegram chat.
- /investigate, /proposal and /new work there as on Telegram; an answer carries the camera pictures VESTA looked at and
  the page it made; a report's "being prepared" line is replaced by the report.
- An action asked for on the tablet is sent for approval to the owner's Telegram chats, as today.

## 0.12.379

What you will see:
- A problem VESTA still has open gets its record on the tablet again when the tablet app does not hold it (VESTA was
  moved to another tablet app, or its records were reset): Timmerflotte_2623, LED Strip, #83 and #88 come back under
  Messages › Issues with their Open Ticket and Close buttons, shortly after VESTA starts.

## 0.12.378

What you will see (architecture review, 29 October 2026):
- When Telegram refuses one person's copy of an alert, the tablet still shows ONE card for it, naming everyone it was
  for, in place of the villa's own message.
- A message the tablet app refused once (while it restarted) reaches it at VESTA's next try.

## 0.12.377

What you will see:
- VESTA's reports (the morning digest, the weekly and monthly reports, the owner's weekly lines, the night check's
  message) reach the wall tablet's new Messages › Reports, each with its page when it has one. Telegram is unchanged.
- A report sent in two languages is one line on the tablet, in English when there is an English version.
- Needs the VESTA Kiosk 2.496.579 or later for the Reports filter.

## 0.12.376

What you will see:
- A ticket closed as a second copy of an alert's fault, and the investigation report's alert lines, name the alert
  "#91-P2" too.
- Nothing else changes: from the review of tickets 26-27, a priority is checked against one list shared with the
  tablet, an alert's name is read one way everywhere (Telegram's heading included), and a card's "To:" and its list of
  the villa's messages it stands for are trimmed like every other part.

## 0.12.375

What you will see:
- Every message, report and notice names an alert as Telegram's title does, "#91-P2": the morning digest's "Still
  open", the assistant's "Open alerts", the night check's "Followed by alert #41-P2", and the short line left on an
  older Telegram message ("#91-P2 · see the newer message below").

## 0.12.374

What you will see:
- On the tablet (VESTA (dev2) 2.496.574 or later), an alert's ticket, its open issue and its Watch line are named as on
  Telegram: "#91-P2 · …". A ticket made before gets its priority within 5min; when an alert's priority changes, its
  ticket follows.

## 0.12.373

What you will see:
- On the tablet (VESTA (dev2) 2.496.573 or later), a card's "To:" reads exactly as on Telegram. Nothing else changes:
  VESTA now names each card and finishes each copy for the tablet through one shared piece each.

## 0.12.372

What you will see:
- On the tablet (VESTA (dev2) 2.496.569 or later), an alert VESTA took over is one card in Messages, in place of the
  villa's own message of it: also when the villa repeats the alert, or when Telegram refused the villa's message.

## 0.12.371

What you will see:
- Nothing yet on screen. The tablet's add-on now also receives the message VESTA sends when a report you asked for was
  cut by a restart ("could not be prepared"), as it does for the morning digest and for an alert a person reopened in the
  Cockpit (both already did; they are now checked by a test). A question VESTA could not answer after a restart stays
  in the conversation only.

## 0.12.370

What you will see:
- Nothing yet on screen. Every message VESTA writes on Telegram (an alert it took over, its reminders and escalations, a
  camera snapshot, an approval request, the night check, the morning digest, its notes to you) is now also handed to the
  tablet's add-on as it stands, and replaced there when VESTA rewrites it. The Messages list shows them in the next
  tablet release (it needs the tablet's add-on at 2.496.568 or later; an older one simply keeps none).
- Telegram is not slowed by it: the copy for the tablet goes in the background, and a tablet that is down or slow loses
  only that copy.

## 0.12.369

What you will see:
- Nothing changes on screen. VESTA now reads its alert icons (⚠️, ⚠️ ⚙️, ✅) from the list it shares with the tablet,
  so the tablet always reads a cleared alarm as cleared.

## 0.12.368

What you will see:
- A ticket on the tablet now tells its alert's whole short story, as Telegram's "Status:" does: the alert sent and to
  whom, each reminder, an escalation, a button pressed, a note sent when it closed. Until now it started at the first
  reminder, and only what came after the ticket was made.
- A button pressed on Telegram says so on the tablet: "🆘 Need help on Telegram", with who pressed it.
- A ticket taken on in the Cockpit is not told twice: the tablet says it already ("in progress since … by …").

## 0.12.367

What you will see:
- A new card on the Rules tab, "Device kinds": every device the agent reads power or energy for, with what the agent
  thinks it is (Motor, Appliance, Lighting or Meter) and a drop-down to change it. Each row says "Guessed" or
  "Chosen here"; "Back to the guess" undoes a choice. A change is saved at once, listed in Overview › Page changes
  (with Undo), and counts from the next night check and report: a Motor gets the running checks at night, Lighting and
  Meters are only counted in the energy figures. 10 devices a page, with a search box.
- The kinds you had typed into the villa's helper "vesta_asset_kinds" are moved to this card when the agent starts
  after the update, once (Page changes says how many). The helper is no longer read: you can delete it.

## 0.12.366

What you will see:
- An alert has one name everywhere: the Cockpit's fault, the morning message ("Still open", "Also noted"), the weekly
  page's to-do list and the chat's villa status all show its first line, without the 🚨 or the rule code, with how often it came
  back: "Pool pump stopped (again: 3 times in 7 days)". Before, the Cockpit and the to-do list lost the "again"
  count, and the morning message showed the alert's three lines with the emoji, cut through the count on a long one.
- On the Limits tab, the eight lengths that cut a problem's name are one row, "problems.title_chars". If one of the
  old rows had been changed, the tab says so at the top and names the new row to set.
- One list of the kinds of device watched for going offline, for the night check, the reports and the chat: power,
  energy, security, levels, running hours, water, generation, batteries and network devices (routers, access
  points). A router or a battery device that goes offline now gets its offline fault and night-check message like any
  other device, and a water meter or solar inverter offline is now in the weekly report's offline table and in the
  chat's answer. The list is one row on the Limits tab, "offline.watched_kinds".
- On the Rules tab, "Approve buttons work for" and "Siren stops after" accept the same numbers as their Limits rows
  (1 to 1440 and 1 to 60 minutes), read from the one place the agent checks them.

## 0.12.365

What you will see:
- Asking VESTA how long a pump ran (a chat question, or "Investigate") now counts its running hours by the same rule as
  the night check, the weekly report and the energy pages, including the pump's own baseline setting. The same pump
  on the same day no longer gets two different answers.
- A device that still answers through another of its sensors (a door's Wi-Fi signal while its lock reads
  "unavailable") no longer has an offline fault opened and closed again every 5 minutes: it is not offline, at night
  or in between.
- Batteries and offline faults read exactly as before: their levels, steps and closing sentences are unchanged.

## 0.12.364

What you will see:
- An alert card in a chat set to another language now says what was done in the Cockpit in that language too:
  "Ticket ouvert dans le Cockpit le 27/10/2026 10:20 (Luc).", "Clôturé dans le Cockpit le …", "Rouvert dans le
  Cockpit le … Merci de vérifier à nouveau.". These lines came in English before. English chats read as before.
- The same holds for what follows a close in the Cockpit ("… but still there", "confirmed") and for the line kept in
  the card's history once a ticket is opened.
- Night-check messages stay in English for every chat, as the rest of those messages are.

## 0.12.363

What you will see:
- A night-check message (a critical device offline, a battery at 10%) now tells its story in a Status section, as an
  alert card does: "✅ Back to normal at 14:05, watched until 02:00", then "⚠️ Still there after the close at 14:45"
  or "⚠️ Reopened in the Cockpit at 14:50 by Owner", then "✅ Closed at 02:00: it did not come back". Each new line
  strikes the one before it, so only where the problem stands now reads plain. A message about several problems names
  each one at the start of its lines, and strikes each problem's earlier lines only.
- No separate "Fault still there after the close" or "Fault reopened in the Cockpit" message any more for a problem a
  night-check message told: that message is updated instead. A problem no message told (a minor one) still gets its
  own message, as it is the only word of it.

## 0.12.362

What you will see:
- A device that goes offline and is then taken up by one of the villa's own alerts no longer shows twice in the
  Cockpit's Open issues until 02:00: within 5 minutes its fault closes as "Followed by alert #41, which says when it is
  back.", and its Telegram message says the same.
- A night-check message (a critical device offline, a battery at 10%) no longer says a bare "Back to normal" while the
  Cockpit still watches the problem: it says "✅ Back to normal at 14:05, watched until 02:00". At that night check the
  same line becomes "✅ Closed at 02:00: it did not come back", or "⚠️ Back again at 02:00".
- When such a problem is still there after a close, or is reopened in the Cockpit, you still get the message that asks
  to look again, and the first message is updated too ("⚠️ Still there after the close at 14:45"), so it never still
  says "Back to normal".
- These words are in the maintenance skill's settings, as before.

## 0.12.361

What you will see:
- After a restart of the villa's system, a sensor that had already gone silent is reported at once, with how long it
  has really been silent ("has not reported for 3d …"), not a day later. Its open problem no longer shows "Cleared"
  after a restart and comes back the next day. Another reading of the same device, refreshed only by the restart, no
  longer counts as the device still reporting.
- When the villa comes back online, its "no contact" alert closes without a watch: a new outage is a new alert, and
  the old one is never told "it did not come back".
- A closed alert's watch is one length everywhere: Telegram's "Watch …", the Cockpit's "VESTA confirms by …" and the
  "(watch)" title. With the reopen window set to 0, an alert the villa clears is watched nowhere; after a Done that
  VESTA checks again, it is watched until that check.

## 0.12.360

What you will see:
- A restart of the villa's system is no longer taken for the moment a door was unlocked or a sensor last reported:
  - the reports and the chat say "unlocked since Saturday 18:25", not the restart's "Sunday 13:29";
  - "has not reported for 3d …" counts from the sensor's last real reading, not from the restart.

## 0.12.359

What you will see:
- A device offline since before the villa's history the Agent reads says "offline for over 7d 22h", never "7d 22h"
  counted from the start of that read (Timmerflotte_2623 is offline since 17 Oct or earlier). How far back it reads
  is a setting on the Limits page (7 days).

## 0.12.358

What you will see:
- A pump's or a meter's use is compared with earlier days in the same state: days with guests with days with guests,
  an empty villa with empty days. Guests arriving is no longer a fault ("House Pump used 2.73 kWh/day … against a
  normal 0.14", a quiet month); a fault says which normal it used ("… against a normal 0.14 kWh/day when the villa is
  empty"). Until there are a few such days, only what guests cannot explain is said: using less while occupied, more
  while empty (a leak in an empty villa). The energy report's "versus its usual level" follows the same rule.
- Without the villa's "empty" helper, or on a day it did not report, everything is compared as before.

## 0.12.357

What you will see:
- Telegram: once an alert's watch is over, its Status lines are struck through too, all but the last ("✅ Closed on
  …: it did not come back within 1h."), which stays as it is.

## 0.12.356

What you will see:
- Telegram: an alert that clears is titled "(watch)" while it can still come back as the same alert (its "Watch 1h").
  When the watch ends, every copy is updated once more: the "Cleared on … Watch 1h." line moves up into the Status,
  a last line says "✅ Closed on 25/10/2026 19:54: it did not come back within 1h.", the title reads "(closed)" and the
  alert's text is struck through. The time is the moment the watch ended, the time its Cockpit card said "VESTA
  confirms by", when the card leaves the Watched list.
- An alert closed earlier today whose watch already ended gets its last update at the Agent's next look.

## 0.12.355

What you will see:
- Cockpit: every closed fault stays as "being confirmed" while VESTA still watches it, not only one a person closed.
  An alert that clears by itself is watched for its "Watch 1h" (the time a return reopens it under the same number);
  a night-check fault until the next night check. Shown by VESTA Kiosk 2.496.534.

## 0.12.354

What you will see:
- Every Telegram message (alerts, approvals, a doorbell's or a camera's photo, an answer with a button pressed): no
  empty line before "Status:" any more; it follows the text directly. A message already sent keeps its look until it
  next changes.
- The villa's own alerts (sent when the Agent is down) need the new layout file: copy custom_templates/
  vesta_message.jinja and packages/vesta_message.yaml to the villa, then reload custom templates.

## 0.12.353

What you will see:
- A device is reported offline only when none of its parts answers. A camera whose stream, Wi-Fi signal or noise
  sensor still reports is not offline because its event sensors (motion, person detection) wait for their next event
  ("Tapo Server Room has been offline for 5d 13h" while it worked). Such a card already open closes at the next
  check, saying the device answers.

## 0.12.352

What you will see:
- "Devices offline" messages, the daily report and the chat status say how long a device has REALLY been offline,
  read from the villa's history: a restart of the villa's system no longer starts the count again ("Timmerflotte_2623
  has been offline for 10h 2min" while it had been offline for days).
- An "integration (N devices) offline" line now appears only when those devices went offline together (within
  `integration_down_window_minutes`, 30min, a new setting of preventive-maintenance on the Limits tab). Three devices
  offline for three unrelated reasons are three separate lines, each with its own time ("matter integration (3
  devices)" last night, while the integration and its other devices worked).

## 0.12.351

What you will see:
- An alert card in another language shows only the translation. An AI reply with words around it ("Voici la
  traduction : …") is no longer printed on the card: the AI is asked again at once.
- The villa's own messages keep every device's name as written, like alert cards do ("House Pump" stays "House Pump"
  in French), and one translation serves every device.
- Overview › Scheduled jobs run: a job that ran keeps its own name after another job of the skill is deleted (it read
  the next job's name).
- Limits tab and Page changes: "Delete conversation context at" reads "After 12 hours of silence", never
  "after_8h_silence", in the save message, in "Changed from its usual" and in Page changes; a skill's change says its
  value before and after. A setting counted as a share (from 0 to 1) refuses a value above 1.

## 0.12.350

What you will see:
- Skills: an "Import skill" button beside "New skill" takes a .skill file made offline, the way Claude imports one (a
  zip of one skill folder with its SKILL.md, scripts, references, assets). The skill is checked as a save is, then
  appears in the list. A skill of the same name already here is refused, never replaced. Its scripts are kept but run
  only once its skill.yaml declares them, as for every skill.

## 0.12.349

- Nothing changes in the app. The rules every contributor's Claude follows (CLAUDE.md and the rules folder) and the
  guards that keep work off main are now part of this branch too, the same as the Kiosk's; a release stops when they
  differ.

## 0.12.348

What you will see:
- Skills, a guide's View mode: numbered steps keep their own numbers (1, 2, 3…) as written in the file, even when
  each step has its own points under it. They all read "1." before.

## 0.12.347

What you will see:
- An alert card's lines now reach every chat in its own language even when the AI answers in a slightly different
  form than asked. "Master Bedroom Aqara is unlocked for 10min" stayed English on the French chat because the AI's
  answer was not read; now it is read, and if it still cannot be read the AI is asked once more at once.
- Lines that stayed English for that reason are translated again on the next card, without waiting a day.

## 0.12.346

What you will see:
- Rules › Devices: "Asleep between reports" no longer has a sentence under it. Where the list is set, and what the
  agent does with it, is behind the (i) next to the title.

## 0.12.345

What you will see:
- Skills, reading a SKILL.md on a phone: a table now keeps its columns readable and scrolls sideways if it is too wide,
  instead of breaking a column one letter per line. A long setting chip (such as telegram.message_chars) wraps inside
  the screen.
- Limits: "Delete conversation context at" offers the same words as the Rules tab ("Every day at 02:00"), following
  its settings.
- Page changes: a person who appears twice under the same name, or a list emptied, is now told apart correctly.
- Scheduled jobs: deleting or moving a job never takes another job's run for the day, and a job moved to a later time
  runs once that day.
- The villa's own messages: each one is redrawn in the order the villa wrote them, in the chat's current language.
  Device names stay as they are and are never sent for translation. The record of them stays small.
- The guides no longer say a setting's unit a second time after its chip.
- Opening a skill or the Limits tab no longer pauses the page while the code is read.

