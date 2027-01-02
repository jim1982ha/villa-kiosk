"""The tests' VESTA Kiosk: the REAL vesta_agent.kiosk.Kiosk over an in-memory Facility records document.

⚠️ NO RULE OF ITS OWN (architecture review, 2026-10-14). The stand-in used to re-implement the Kiosk's ticket rules and
drifted from them in five places — a resolve recorded no person and no completion, a fault a person closed could still
be retitled, a reopen of an unknown fault "succeeded" — so a Done lost in a Kiosk outage and recorded as "cleared by
the agent" passed every test. Now only the transport is replaced (`_req`: GET/PUT /agent/v1/fm-data, info, heartbeat);
every rule runs as in production. What a PERSON does in the Cockpit is written to the document as the Kiosk app writes
it (held, person_closes, person_reopens, person_moves, person_renames).

Views, read from the document (for assertions):
    tickets   [(title it was created with, entity_id)] the agent created, ids t1, t2 …   notes, ticket_documents: same order
    resolved  [ticket id] the agent resolved            reopened  [(ticket id, title)] the agent reopened
    readings  [(ticket id, title)] under a person's title    titles  {ticket id: title now}    numbers  {ticket id: #N}
    ticket(tid)  the record itself        documents  [html] kept (None: a Kiosk older than 2.496.326, keeps none)
"""
from __future__ import annotations

import copy
import json
import re
from pathlib import Path

from vesta_agent.kiosk import CLEARED, HELP, READING, REOPENED, RETITLED, Kiosk, KioskError, _mine

PERSON_AT = "2026-10-01T08:00:00.000Z"
#: The step kinds this Kiosk shows, the fault fields and check words it reads (/agent/v1/info `step_kinds`,
#: `ticket_fields`, `ticket_checks`), from
#: the agreement the host carries — as the Kiosk's proxy answers them.
_AGREEMENT = json.loads((Path(__file__).resolve().parents[2] / "rootfs/opt/vesta/host/agent-contract.json").read_text())
STEP_KINDS = _AGREEMENT["ticketUpdate"]["kinds"]
TICKET_FIELDS = sorted(_AGREEMENT["ticket"]["fields"])
TICKET_CHECKS = list(_AGREEMENT["ticket"]["checks"])
#: What a message's rewrite keeps of the record it replaces, as the add-on keeps it (vestaMessage.keptOnRewrite)
KEPT_ON_REWRITE = tuple(_AGREEMENT["vestaMessage"]["keptOnRewrite"])
CONVERSATION = _AGREEMENT["conversation"]
#: VESTA's messages as the add-on keeps them (vestaMessage: its limits, its examples)
VESTA_MESSAGE = _AGREEMENT["vestaMessage"]
#: The add-on's own patterns for a page (a document id, FM_EVIDENCE_ID_RE) and a language code
#: (VESTA_MESSAGE_LANGUAGE_RE): the examples hold the fake to them (test_contract_messages.py)
_PAGE_ID = re.compile(r"^[A-Za-z0-9_-]{6,64}$")
_LANGUAGE = re.compile(r"^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?$")


def message_record(body) -> dict | None:
    """The record the add-on keeps of one pushed message, less its `seq` and `at` (supervisor-proxy
    _vesta_message_record), or None when it refuses it. ⚠️ THE FAKE KEPT EVERYTHING IT WAS SENT (architecture review
    round 13, 2026-11-01): the add-on quietly drops a part it does not accept and still answers 200, so a test could pass
    on a page, a button or a language the tablet never shows."""
    limits = VESTA_MESSAGE["limits"]
    if not isinstance(body, dict):
        return None
    text = lambda v, name: v.strip()[:int(limits.get(name) or 0)] if isinstance(v, str) else ""   # noqa: E731
    lines = lambda v, many, one: [x for x in (text(x, one) for x in (v if isinstance(v, list) else [])) if x][  # noqa: E731
        :int(limits.get(many) or 0)]
    page = lambda v: v if isinstance(v, str) and _PAGE_ID.fullmatch(v) else ""   # noqa: E731
    language = lambda c: isinstance(c, str) and bool(_LANGUAGE.match(c)) and len(c) <= int(limits.get("language") or 0)  # noqa: E731
    rec = {"key": text(body.get("key"), "key")}
    if isinstance(body.get("at"), str):                   # its moment as sent (the add-on stamps its own when none)
        rec["at"] = body["at"]
    if isinstance(body.get("photo"), str) and body["photo"]:   # the add-on keeps the picture apart and names it in the
        rec["photo"] = body["photo"]                            # record (_keep_pushed_photo); here, the picture as sent
    # a visit's photos: a file of the villa's media folder the add-on copies (_announcement_photo_sources), or VESTA's own
    # picture (base64) it keeps (_keep_pushed_photo); here, as sent
    if pics := [{f: p[f] for f in ("path", "photo", "label", "at", "strongest") if f in p} for p in body.get("photos") or []
                if isinstance(p, dict) and (isinstance(p.get("path"), str) or isinstance(p.get("photo"), str))
                ][:int(limits.get("photos") or 0)]:
        rec["photos"] = pics
    for field in ("title", "to", "lead", "body", "stage", "mark", "report"):
        if value := text(body.get(field), field):
            rec[field] = value
    for field, one in (("roles", "role"), ("status", "statusLine"), ("takes", "key")):
        if value := lines(body.get(field), field, one):
            rec[field] = value
    if value := page(body.get("page")):
        rec["page"] = value
    if body.get("quiet") is True:                         # a step that does not ring: no pop-up (only true is kept)
        rec["quiet"] = True
    if language(body.get("language")):
        rec["language"] = body["language"]
    buttons = []
    for b in body.get("buttons") if isinstance(body.get("buttons"), list) else []:
        made = {f: text(b.get(f), f) for f in ("label", "kind", "id")} if isinstance(b, dict) else {}
        if made and all(made.values()) and len(buttons) < int(limits.get("buttons") or 0):
            buttons.append(made)
    if buttons:
        rec["buttons"] = buttons
    langs = {}
    for code, words in body.get("languages").items() if isinstance(body.get("languages"), dict) else ():
        if language(code) and isinstance(words, dict) and len(langs) < int(limits.get("languages") or 0):
            one = {"body": text(words.get("body"), "body"), "status": lines(words.get("status"), "status", "statusLine"),
                   "page": page(words.get("page"))}
            if one["body"] or one["status"]:
                langs[code] = {k: v for k, v in one.items() if v}
    if langs:
        rec["languages"] = langs
    return rec if rec["key"] and any(f in rec for f in ("title", "lead", "body", "status")) else None


class FakeKiosk(Kiosk):
    def __init__(self, *tickets: dict):
        super().__init__("http://kiosk.invalid", "token")
        self.doc = {"data": {"tickets": [copy.deepcopy(t) for t in tickets]}, "rev": 1}
        self.info = {"contract": 1, "step_kinds": list(STEP_KINDS), "ticket_fields": list(TICKET_FIELDS),
                     "ticket_checks": list(TICKET_CHECKS)}
        self.documents: list | None = []
        self._made: list[str] = []
        self._for: dict[str, str] = {}         # {what asked for a fault: its id}, the same when asked again
        self._refused: dict[str, tuple[int, str]] = {}   # refuses(): {ticket id: (status, the proxy's sentence)}
        self.pushed: list[dict] = []           # every message pushed for the tablet, in order (/agent/v1/vesta-message)
        self.messages: dict[str, dict] = {}    # …and what the tablet holds: the last of each key (the add-on replaces by key)
        self.keeps_messages = True             # False plays an older Kiosk (404): it keeps none
        self.message_refusals = 0              # how many pushes it answers 500 first (a Kiosk restarting)
        self.unreachable = False               # True plays a Kiosk down: every request fails to connect
        self.asks: list[dict] = []             # the tablets' questions it keeps (person_asks), numbered as the add-on does
        self.turns: dict[str, dict] = {}       # each conversation turn the agent wrote, by key (a rewrite replaces it)
        self.turns_pushed: list[dict] = []     # ...and every write, in order
        self.keeps_turns = True                # False plays an older Kiosk (404): no inbox, no conversation
        self.voices: dict[str, bytes] = {}     # each spoken question's WAV still kept (person_speaks), read once
        self.heard: dict[str, str] = {}        # the words the agent heard, by the person's line (ask:<seq>)
        self.speeches: dict[str, tuple] = {}   # each answer's sound kept (/agent/v1/speech): name → (bytes, type)
        self.villa: list[dict] = []            # the villa model's devices (/agent/v1/villa-model): entity_id, type, category

    # ------------------------------------------------------------------ the one thing replaced: the transport
    async def _req(self, method, path, body=None, content=None, **_):
        if self.unreachable:
            raise KioskError(f"{method} {path}: ClientConnectorError")
        if path == "/agent/v1/speech":
            # the add-on's rule (_keep_speech): a sound of a kind it plays, under the agreement's cap, kept under a name
            data, kind = content
            if not self.keeps_turns or kind not in CONVERSATION["voice"]["answerTypes"] \
                    or len(data) > CONVERSATION["voice"]["answerBytes"]:
                return (404, {"error": "not found"}) if not self.keeps_turns else (400, {"error": "not a sound"})
            name = f"{len(self.speeches) + 1:032x}"
            self.speeches[name] = (data, kind)
            return 200, {"name": name}
        if path.startswith("/agent/v1/voice/"):
            # the add-on's rule (_take_voice): the sound read ONCE, then gone
            data = self.voices.pop(path.rsplit("/", 1)[1], None) if self.keeps_turns else None
            return (200, data) if data is not None else (404, {"error": "not found"})
        if path == "/agent/v1/conversation-turn" and "heard" in (body or {}):
            # the add-on's rule (_heard_line): onto a spoken question of that profile, once
            ask = next((a for a in self.asks if f"{CONVERSATION['keys']['ask']}{a['seq']}" == body.get("key")), None)
            if (ask is None or "voice" not in ask or ask["profile"] != body.get("profile") or body["key"] in self.heard
                    or set(body) != {"key", "profile", "heard"}):
                return 400, {"error": "not a spoken question"}
            self.heard[body["key"]] = body["heard"].strip()
            return 200, {"ok": True}
        if path.startswith("/agent/v1/inbox"):
            if not self.keeps_turns:
                return 404, {"error": "not found"}
            after = int(path.split("after=")[1]) if "after=" in path else None
            items = [a for a in self.asks if after is None or a["seq"] > after]
            return 200, {"asks": copy.deepcopy(items), "last": self.asks[-1]["seq"] if self.asks else 0,
                         "first": self.asks[0]["seq"] if self.asks else 1}
        if path == "/agent/v1/conversation-turn":
            if not self.keeps_turns:
                return 404, {"error": "not found"}
            # the add-on's rule (_turn_record), held to the agreement's examples (test_contract_turns.py): a key that is
            # not a person's line and not too long, a profile it names, something said or withdrawn
            key, said = body.get("key"), isinstance(body.get("text"), str) and body["text"].strip()
            if (not isinstance(key, str) or not key.strip() or key.strip().startswith(CONVERSATION["keys"]["ask"])
                    or len(key) > CONVERSATION["limits"]["key"] or body.get("profile") not in CONVERSATION["profiles"]
                    or not (body.get("gone") is True or said or body.get("photos") or body.get("page")
                            or body.get("typing") is True)):
                return 400, {"error": "not a turn"}
            self.turns_pushed.append(copy.deepcopy(body))
            self.turns[body["key"]] = copy.deepcopy(body)
            return 200, {"ok": True, "seq": len(self.turns_pushed)}
        if path == "/agent/v1/fm-data":
            if method == "GET":
                return 200, copy.deepcopy(self.doc)
            if body.get("rev") != self.doc["rev"]:
                return 409, {"error": "changed since read"}
            for tid, (status, sentence) in self._refused.items():
                was = next((t for t in self._all() if t.get("id") == tid), None)
                now = next((t for t in body["data"].get("tickets") or [] if t.get("id") == tid), None)
                if was != now:                                # a write that touches a refused fault: the proxy's no
                    return status, {"error": sentence}
            self.doc["data"], self.doc["rev"] = copy.deepcopy(body["data"]), self.doc["rev"] + 1   # in place: a test
                                                                                                # may hold self.doc
            return 200, {}
        if path == "/agent/v1/info":
            return 200, dict(self.info)
        if path == "/agent/v1/villa-model":
            return 200, {"rooms": [], "devices": copy.deepcopy(self.villa)}
        if path == "/agent/v1/vesta-message":
            if not self.keeps_messages:
                return 404, {"error": "not found"}
            if self.message_refusals:
                self.message_refusals -= 1
                return 500, {"error": "restarting"}
            kept = message_record(body)                       # what the add-on keeps of it, as the add-on keeps it
            if kept is None:
                return 400, {"error": "not a message"}
            self.pushed.append(copy.deepcopy(body))
            # the agreement's rule, as the add-on keeps it (_announcements_with): what a rewrite naming none keeps
            was = self.messages.get(kept["key"]) or {}
            self.messages[kept["key"]] = {**{f: was[f] for f in KEPT_ON_REWRITE if f in was and f not in kept}, **kept}
            return 200, {"ok": True, "seq": len(self.pushed)}
        return 200, {}

    def _ticket_id(self, request: str | None = None) -> str:
        if request in self._for:
            return self._for[request]
        tid = f"t{len(self._made) + 1}"
        self._made.append(tid)
        if request:
            self._for[request] = tid
        return tid

    def fault_id_of(self, request: str) -> str:
        return self._for.get(request, "")

    async def add_document(self, html: bytes, did: str | None = None):
        """A Kiosk that holds documents (2.496.326+); `self.documents = None` plays an older one (no document kept)."""
        if self.documents is None:
            return None
        self.documents.append(html)
        return did or f"d{len(self.documents)}"

    def refuses(self, tid: str, status: int = 403, sentence: str = "this write is not allowed") -> None:
        """The Kiosk's proxy refuses every write that changes fault `tid` (a new one included: its id is the next the
        agent makes, t1, t2 …), answering `status` and its own `sentence` — as it refuses a removal or an unknown field."""
        self._refused[tid] = (status, sentence)

    def person_asks(self, profile: str, text: str) -> dict:
        """A question typed on a tablet signed in as `profile`, kept in the inbox as the add-on keeps it (stamped)."""
        ask = {"seq": (self.asks[-1]["seq"] if self.asks else 0) + 1, "at": PERSON_AT, "profile": profile, "text": text}
        self.asks.append(ask)
        return ask

    def person_speaks(self, profile: str, wav: bytes) -> dict:
        """A question spoken on a tablet signed in as `profile` (hold to talk): its WAV kept apart, the ask naming it."""
        name = f"{len(self.voices) + len(self.asks) + 1:032x}"
        self.voices[name] = wav
        ask = {"seq": (self.asks[-1]["seq"] if self.asks else 0) + 1, "at": PERSON_AT, "profile": profile, "voice": name}
        self.asks.append(ask)
        return ask

    def person_presses(self, profile: str, key: str, kind: str, bid: str) -> dict:
        """One of VESTA's buttons pressed on a tablet signed in as `profile`, kept as the add-on keeps it (stamped)."""
        ask = {"seq": (self.asks[-1]["seq"] if self.asks else 0) + 1, "at": PERSON_AT, "profile": profile,
               "press": {"key": key, "kind": kind, "id": bid}}
        self.asks.append(ask)
        return ask

    def records_changed(self) -> dict:
        """A person's step on a card (Done, Need help, …) leaving the wake in the inbox as the add-on does (the agreement's
        conversation.recordsChanged, no profile): ONE kept at most, a newer one replacing it."""
        ask = {"seq": (self.asks[-1]["seq"] if self.asks else 0) + 1, "at": PERSON_AT, **CONVERSATION["recordsChanged"]}
        self.asks = [a for a in self.asks if not all(a.get(k) == v for k, v in CONVERSATION["recordsChanged"].items())]
        self.asks.append(ask)
        return ask

    def conversation(self, profile: str) -> list[dict]:
        """What the tablet of `profile` shows of VESTA's answers, in order: each turn as it stands, none withdrawn."""
        return [t for t in self.turns.values() if t.get("profile") == profile and not t.get("gone") and "answers" not in t
                and not t.get("typing")]

    def answer(self, profile: str, press: int) -> str | None:
        """What the tablet shows under the button of press `press`: VESTA's short answer."""
        return next((t["text"] for t in self.turns.values() if t.get("profile") == profile and t.get("answers") == press),
                    None)

    # ------------------------------------------------------------------ what a person does in the Cockpit
    def _all(self) -> list[dict]:
        return self.doc["data"].setdefault("tickets", [])

    def ticket(self, tid: str) -> dict:
        return next(t for t in self._all() if t.get("id") == tid)

    def _step(self, tid: str, step: dict, **fields) -> None:
        t = self.ticket(tid)
        t.update(fields)
        t["updates"] = list(t.get("updates") or []) + [{"photoIds": [], **step}]
        self.doc["rev"] += 1

    def held(self, *ids: str, title: str = "", status: str = "open") -> None:
        """Faults the Kiosk has from before (no step of the agent's: the agent never said their title)."""
        for tid in ids:
            self._all().append({"id": tid, "title": title or tid, "status": status, "openedAt": PERSON_AT,
                                "photoIds": [], "updates": []})

    def person_closes(self, tid: str, by: str = "Facility manager", at: str = PERSON_AT, cockpit: bool = False,
                      lasting: bool = False, nothing: bool = False) -> None:
        """A person's close. `cockpit`: the Cockpit card's Done (fmEngine.withTicketAdvanced: work done, a note, no kind)
        — else a close with no kind (a ticket's "Mark resolved"). `nothing`: its "No action needed"
        (fmEngine.withTicketClosed: kind "cleared", "Closed without action", by the profile). `lasting`: its "Not a
        problem" (withTicketClosed too, while it lasts: the step's `lasting`).

        ⚠️ `cockpit` WROTE "No action needed" (architecture review 24): the Kiosk's Done became work done (owner,
        2026-10-30, its review round 4); this fake kept the cleared close, so the tests read "No action needed" as "Done
        in the Cockpit", as the engine did."""
        step = {"at": at, "status": "resolved", "by": by}
        if cockpit:
            step.update(note="Done", photoIds=[])
        if nothing or lasting:
            step.update(kind=CLEARED, note="Closed without action", photoIds=[])
        if lasting:
            step["lasting"] = True
        self._step(tid, step, status="resolved", resolvedAt=at)

    def person_does(self, tid: str, who: str = "JM", at: str = PERSON_AT) -> None:
        """Done on an issue card, recorded as WORK DONE (review round 4, 2026-10-30 evening): the fault resolved by the
        person, with a completion naming them (Recent work) — the shape a Telegram Done's resolve_ticket(who) writes."""
        self._step(tid, {"at": at, "status": "resolved", "by": who, "who": who}, status="resolved", resolvedAt=at)
        data = self.doc["data"]
        data["completions"] = list(data.get("completions") or []) + [{
            "id": f"cp-{tid}", "scheduleId": "", "ticketId": tid, "at": at, "by": who, "who": who, "photoIds": []}]

    def person_reopens(self, tid: str, by: str = "Owner", at: str = "2099-01-01T00:00:00.000Z") -> None:
        self.ticket(tid).pop("resolvedAt", None)
        self._step(tid, {"at": at, "status": "open", "by": by, "kind": REOPENED}, status="open")

    def person_helps(self, tid: str, by: str = "JM", at: str = PERSON_AT) -> None:
        """Need help pressed on its card in the Cockpit: a step of kind "help", its status unchanged."""
        self._step(tid, {"at": at, "status": self.ticket(tid)["status"], "by": by, "kind": HELP})

    def person_moves(self, tid: str, by: str = "Facility manager", at: str = PERSON_AT) -> None:
        """Picked up ("Open ticket" in the Cockpit): in progress, the person's step last."""
        self._step(tid, {"at": at, "status": "in_progress", "by": by}, status="in_progress")

    def person_renames(self, tid: str, title: str, by: str = "Owner", at: str = PERSON_AT) -> None:
        was = self.ticket(tid).get("title")
        self._step(tid, {"at": at, "status": self.ticket(tid)["status"], "by": by, "kind": RETITLED,
                         "title": title, "was": was}, title=title)

    # ------------------------------------------------------------------ views, read from the document
    def _kept(self) -> list[str]:
        """The ids the agent made that the document holds (one the proxy refused was never written)."""
        return [t for t in self._made if any(x.get("id") == t for x in self._all())]

    @property
    def tickets(self) -> list[tuple]:
        return [((self.ticket(t).get("updates") or [{}])[0].get("title") or self.ticket(t)["title"],
                 self.ticket(t).get("entityId")) for t in self._kept()]

    @property
    def notes(self) -> list:
        return [self.ticket(t).get("note") for t in self._kept()]

    @property
    def ticket_documents(self) -> list[list[str]]:
        return [list(self.ticket(t).get("documentIds") or []) for t in self._kept()]

    @property
    def titles(self) -> dict[str, str]:
        return {t["id"]: t.get("title") for t in self._all()}

    @property
    def origins(self) -> dict[str, str]:
        return {t["id"]: t["origin"] for t in self._all() if "origin" in t}

    @property
    def numbers(self) -> dict[str, int]:
        return {t["id"]: t["alertNumber"] for t in self._all() if "alertNumber" in t}

    def _steps(self, kind=None):
        for t in self._all():
            for u in t.get("updates") or []:
                if _mine(u) and (kind is None or u.get("kind") == kind):
                    yield t, u

    @property
    def resolved(self) -> list[str]:
        """Faults the agent resolved and that are still resolved, in the order it resolved them."""
        done = [(u["at"], i, t["id"]) for i, (t, u) in enumerate(self._steps())
                if u.get("status") == "resolved" and t.get("status") == "resolved"]
        return [tid for _, _, tid in sorted(done)]

    @property
    def reopened(self) -> list[tuple[str, str]]:
        return [(t["id"], u.get("title")) for t, u in self._steps(REOPENED)]

    @property
    def readings(self) -> list[tuple[str, str]]:
        return [(t["id"], u.get("title")) for t, u in self._steps(READING)]

    @property
    def cleared(self) -> list[str]:
        """Faults the agent closed as its own clearing (no work done), not a person's Done."""
        return [t["id"] for t, u in self._steps(CLEARED)]

