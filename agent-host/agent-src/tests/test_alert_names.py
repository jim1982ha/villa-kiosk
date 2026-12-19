"""Which devices an alert names: one reading (vesta_shared.alert_cover.named; architecture review, 2026-12-05). Four
more readers took the first id only, ignored the notes, or kept a comma-joined id whole: an alert about two doors was
checked on one of them, or on a "device" called "lock.a,lock.b" that does not exist."""
from __future__ import annotations

import json
import os

from helpers import STARTER_SKILLS
from vesta_shared.ha_client import HABase


def test_an_alert_about_two_devices_is_checked_on_both(monkeypatch):
    monkeypatch.syspath_prepend(os.path.join(STARTER_SKILLS, "alert-desk", "scripts"))
    import desk
    read = []

    class Cli(HABase):
        def states(self, ids):
            read.extend(ids)
            return {e: {"state": "unlocked", "attributes": {"friendly_name": e}} for e in ids}

        def history(self, ids, start, end):
            return {}

        def template(self, text):
            return "true"
    # its notes name no entities: the alert's own id, joined with a comma, is all there is
    inc = {"entity_id": "lock.front,lock.back", "payload": json.dumps({"claim": "{{ true }}", "state": "unlocked"})}
    there = desk.still_there(inc, Cli()).there
    assert there is True
    assert {"lock.front", "lock.back"} <= set(read) and "lock.front,lock.back" not in read


def test_every_reader_names_the_same_devices():
    from vesta_shared.alert_cover import named, named_in
    inc = {"entity_id": "lock.front,lock.back", "payload": json.dumps({"entities": "lock.side"})}
    assert named(inc) == ["lock.side", "lock.front", "lock.back"]
    assert named_in({"entities": ["lock.side"], "entity_id": "lock.front"}) == ["lock.side", "lock.front"]
