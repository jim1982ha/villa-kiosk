"""The agent's old runs of title changes folded in the Facility record (owner, 2026-12-18: "Fold the old title changes?
I recommend it."): the card reads the same, the record is smaller, and a second fold writes nothing. Synthetic fault."""
from __future__ import annotations

import asyncio
import json

from kiosk_fake import FakeKiosk
from vesta_shared.timeutil import NEVER, moment

AGENT = "VESTA Agent"


def at(minute: int) -> str:
    return f"2026-12-10T08:{minute:02d}:00+00:00"


def history(t: dict) -> list[tuple[str, str]]:
    """What the card's Status lists of a fault, as the Kiosk's faultNotes.faultHistory draws it: every step's note in
    time order, and of its title changes only the last, said as the title it replaced (who renamed it, when a person)."""
    ups = [u for _, u in sorted(enumerate(t["updates"]), key=lambda p: (moment(p[1].get("at")) or NEVER, p[0]))]

    def title_of(u):
        if u.get("kind") in ("retitled", "reading"):
            return u.get("title") or ""
        return None
    titled = [title_of(u) for u in ups]
    renamed = [x if x is not None else (u["title"] if u.get("kind") == "reopened" and u.get("was") and u.get("title")
                                        else None) for x, u in zip(titled, ups)]
    last = max((i for i, x in enumerate(renamed) if x is not None), default=None)
    out = []
    for i, u in enumerate(ups):
        by = f" (renamed by {u['by']})" if u.get("by") and u["by"] != AGENT else ""
        if titled[i] is None:
            if u.get("note"):
                out.append((u["note"], u["at"]))
            if i == last:
                out.append((f"{u['was']}{by}", u["at"]))
        elif i == last and u.get("kind") == "reading":
            out.append((f"VESTA reads: {u['title']}", u["at"]))
        elif i == last:
            out.append((f"{u['was']}{by}", u["at"]))
    return out


def fault() -> dict:
    ups = [{"at": at(0), "status": "open", "photoIds": [], "title": "Relay dropped 1 time", "by": AGENT}]
    title, m = "Relay dropped 1 time", 1
    for n in range(2, 12):                                   # an old run: one step per count, before 0.12.577
        new = f"Relay dropped {n} times"
        ups.append({"at": at(m), "status": "open", "photoIds": [], "kind": "retitled", "title": new, "was": title,
                    "by": AGENT})
        title, m = new, m + 1
    ups.append({"at": at(m), "status": "open", "photoIds": [], "kind": "retitled", "title": "Pool relay", "was": title,
                "by": "Owner", "who": "Owner"})                  # a person's rename ends the run
    title, m = "Pool relay", m + 1
    ups.append({"at": at(m), "status": "open", "photoIds": [], "kind": "noted", "note": "Reminder sent to FM",
                "line": "r1", "by": AGENT})
    m += 1
    for n in (12, 13, 14):                                   # the agent's run after it: the card shows its last step
        new = f"Relay dropped {n} times"
        ups.append({"at": at(m), "status": "open", "photoIds": [], "kind": "retitled", "title": new, "was": title,
                    "by": AGENT})
        title, m = new, m + 1
    ups.append({"at": at(m), "status": "resolved", "photoIds": [], "note": "Done", "by": "Wayan", "who": "Wayan"})
    return {"id": "va-1", "title": title, "status": "resolved", "openedAt": at(0), "photoIds": [], "updates": ups}


def test_old_title_runs_fold_the_card_reads_the_same_and_twice_changes_nothing():
    k = FakeKiosk(fault())
    before = history(k.ticket("va-1"))
    size = len(json.dumps(k.doc))
    assert asyncio.run(k.fold_titles()) == (1, 11), "ten steps of the first run, two of the last"
    after = k.ticket("va-1")
    assert history(after) == before, (history(after), before)
    assert len(json.dumps(k.doc)) < size, "the record is smaller"
    assert [u for u in after["updates"] if u.get("by") == "Owner"] == [u for u in fault()["updates"] if u.get("by") == "Owner"]
    assert [u for u in after["updates"] if u.get("kind") == "noted"] == [u for u in fault()["updates"] if u.get("kind") == "noted"]
    folded = after["updates"][1]
    assert (folded["was"], folded["title"]) == ("Relay dropped 1 time", "Relay dropped 11 times"), \
        "the run is the one step retitled writes now: the title before it, the latest"
    rev = k.doc["rev"]
    assert asyncio.run(k.fold_titles()) == (0, 0) and k.doc["rev"] == rev, "a folded record is not written again"


def test_old_runs_of_readings_under_a_persons_title_fold_too():
    """Under a person's title the agent writes readings, folded as they come as retitled steps are: an old run of them
    folds to its last, the card's "VESTA reads: …" line the same."""
    ups = [{"at": at(0), "status": "open", "photoIds": [], "title": "Relay", "by": AGENT},
           {"at": at(1), "status": "open", "photoIds": [], "kind": "retitled", "title": "Pool relay", "was": "Relay",
            "by": "Owner", "who": "Owner"}]
    ups += [{"at": at(2 + n), "status": "open", "photoIds": [], "kind": "reading", "title": f"Relay dropped {n} times",
             "by": AGENT} for n in range(2, 7)]
    k = FakeKiosk({"id": "va-2", "title": "Pool relay", "status": "open", "openedAt": at(0), "photoIds": [],
                   "updates": ups})
    before = history(k.ticket("va-2"))
    assert asyncio.run(k.fold_titles()) == (1, 4)
    assert history(k.ticket("va-2")) == before and len(k.ticket("va-2")["updates"]) == 3


def test_a_fold_the_vesta_ui_refuses_is_said_and_the_start_goes_on(caplog):
    k = FakeKiosk(fault())
    k.unreachable = True
    assert asyncio.run(k.fold_titles()) == (0, 0)
    assert [r.levelname for r in caplog.records if r.name.startswith("vesta")] == ["WARNING"]
