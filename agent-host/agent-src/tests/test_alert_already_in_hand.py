"""An automation that starts again on a problem already there sends its alert without a sound while VESTA has that very
alert in hand (owner, 2026-12-31, #403: it rang 3h after a reload); anything else rings. The villa's own files, rendered
as its system does: the sensor of packages/vesta_message.yaml, then custom_templates/vesta_repeat.jinja."""
from __future__ import annotations

import ast
import os
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import jinja2
import pytest
import yaml
from jinja2.sandbox import ImmutableSandboxedEnvironment

from vesta_shared import result as R

HA = os.path.join(os.path.dirname(__file__), "..", "homeassistant")
RULE, NOW = "automation.pump_running", datetime(2026, 12, 31, 20, 0, tzinfo=timezone.utc)


class Data(dict):
    __getattr__ = dict.get


class Villa:
    """The villa's note of the alerts VESTA has in hand, and what its rule file answers."""

    def __init__(self):
        self.now, self.alerts = NOW, None
        self.env = ImmutableSandboxedEnvironment(loader=jinja2.FileSystemLoader(os.path.join(HA, "custom_templates")))
        self.env.globals.update(now=lambda: self.now, state_attr=lambda e, a: self.alerts
                                if (e, a) == ("sensor.vesta_alerts_in_hand", "alerts") else None)
        self.env.filters["float"] = lambda v, d=0: float(v or d)
        with open(os.path.join(HA, "packages", "vesta_message.yaml"), encoding="utf-8") as f:
            blocks = yaml.safe_load(f)["template"]
        self.note = next(s for b in blocks for s in b["sensor"] if s["unique_id"] == "vesta_alerts_in_hand")

    def hears(self, kind, **data):
        event = SimpleNamespace(event_type=kind, data=Data(data))
        self.alerts = ast.literal_eval(self.env.from_string(self.note["attributes"]["alerts"]).render(
            trigger=SimpleNamespace(event=event), this=SimpleNamespace(attributes={"alerts": self.alerts})))

    def told(self, *entities, priority="P1", minutes=R.QUIET_FOR_MIN):
        told = R.quiet_rule(403, RULE, f"{RULE}-1", minutes, list(entities), priority)
        self.hears("vesta_alert_quiet", rule_id=told["rule_id"], incident_id=told["run"], entities=told["entities"],
                   priority=told["priority"], **({"for_minutes": told["minutes"]} if "minutes" in told else {}))

    def silent(self, *entities, rule=RULE, priority="P1") -> bool:
        return self.env.get_template("vesta_repeat.jinja").render(
            vr_rule=rule, vr_entities=list(entities), vr_priority=priority) == "true"


def test_the_alert_vesta_has_in_hand_comes_again_without_a_sound():
    v = Villa()
    v.told("s.a", "s.b")
    assert v.silent("s.b", "s.a")
    v.told("s.c")                                    # another device of the same automation: both are kept
    assert v.silent("s.a", "s.b") and v.silent("s.c")


@pytest.mark.parametrize("again", [dict(entities=["s.new"]), dict(entities=["s.a", "s.new"]),
                                   dict(entities=["s.a"], rule="automation.other")])
def test_anything_else_rings(again):
    v = Villa()
    v.told("s.a")
    assert not v.silent(*again.pop("entities"), **again)


def test_a_higher_priority_rings_and_a_lower_one_does_not():
    v = Villa()
    v.told("s.a", priority="P2")
    assert not v.silent("s.a", priority="P1") and v.silent("s.a", priority="P2")
    v.told("s.a", priority="P1")
    assert v.silent("s.a", priority="P2")


def test_nothing_told_rings():
    assert not Villa().silent("s.a")


def test_vesta_stopped_or_not_a_problem_rings():
    v = Villa()
    v.told("s.a")
    v.now += timedelta(minutes=R.QUIET_FOR_MIN + 1)
    assert not v.silent("s.a")
    v.told("s.a")
    v.told("s.a", minutes=None)                      # closed "Not a problem": the next problem rings
    assert not v.silent("s.a")


def test_a_problem_that_ended_rings_when_it_comes_back():
    v = Villa()
    v.told("s.a")
    v.hears("vesta_critical_event", rule_id=RULE, phase="opened", entities=["s.a"])
    v.hears("vesta_critical_event", rule_id=RULE, phase="restated", entities=["s.a"])
    v.hears("vesta_critical_event", rule_id="automation.other", phase="resolved", entities=["s.a"])
    assert v.silent("s.a")
    v.hears("vesta_critical_event", rule_id=RULE, phase="resolved", entities=["s.a"])
    assert not v.silent("s.a")


def test_an_alert_vesta_closed_rings_when_it_comes_back():
    v = Villa()
    v.told("s.a")
    v.told("s.b")
    over = R.in_hand_no_more(403, RULE, ["s.a"])
    v.hears("vesta_alert_quiet", rule_id=over["rule_id"], entities=over["entities"])
    assert not v.silent("s.a") and v.silent("s.b")
