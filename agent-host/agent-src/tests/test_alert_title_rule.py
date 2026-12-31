"""The one rule for the words of every alert the villa's blueprints send (homeassistant/custom_templates/
vesta_title.jinja): the device in the title line, how long with the problem and never after the action, values below
(owner, 2026-12-31). Rendered as the villa's system does. Synthetic devices."""
from __future__ import annotations

import os
import re

import jinja2
import pytest
from jinja2.sandbox import ImmutableSandboxedEnvironment

from vesta_shared.messaging import headline

FILES = os.path.join(os.path.dirname(__file__), "..", "homeassistant", "custom_templates")
#: entity: (its device's name, its own name)
DEVICES = {"b.k": ("Kitchen Leak", "Kitchen Leak Moisture"), "b.l": ("Laundry Leak", "Laundry Leak Moisture"),
           "s.a": ("Phase A", "Phase A Power"), "s.c": ("Phase C", "Phase C Power"), "l.e": ("Front Lock", "Front Lock"),
           "b.h": ("Hub: upstairs", "Hub: upstairs"), "l.k": ("Lock", "Lock"),
           "b.o1": ("Spa pump", "Spa pump Overheating"), "b.o2": ("Spa pump", "Spa pump Overcurrent")}
LEAK, LOAD = "💧 Water leak: close the water now", "🔥 Mains overload: switch off an appliance"


def said(label, watched, bad, limit="", lasted="", **more) -> str:
    env = ImmutableSandboxedEnvironment(loader=jinja2.FileSystemLoader(FILES))
    env.filters["regex_findall"] = lambda text, pattern: re.findall(pattern, text)
    env.filters["regex_replace"] = lambda text, find, put: re.sub(find, put, text)
    env.globals.update(expand=lambda e: [e] if e in DEVICES else [],
                       device_attr=lambda e, a: DEVICES[e][0] if a == "name" else None,
                       state_attr=lambda e, a: DEVICES[e][1] if e in DEVICES else None)
    return env.get_template("vesta_title.jinja").render(vt_label=label, vt_watched=watched, vt_bad=bad, vt_limit=limit,
                                                        vt_for=lasted, **more)


@pytest.mark.parametrize("got, line", [
    ((LEAK, ["b.k", "b.l"], [["b.k", ""]]), "💧 Water leak on Kitchen Leak: close the water now"),
    ((LEAK, ["b.k", "b.l"], [["b.k", ""], ["b.l", ""]]),
     "💧 Water leak on 2 devices: close the water now\nKitchen Leak, Laundry Leak"),
    ((LOAD, ["s.a", "s.c"], [["s.c", "6554 W"]], "over 6200 W", "for 5min"),
     "🔥 Mains overload on Phase C: switch off an appliance\n6554 W, over 6200 W for 5min"),
    (("📡 {Device} offline: check its power", ["b.k"], [["b.k", ""]], "", "for 10min"),
     "📡 Kitchen Leak offline for 10min: check its power"),
    (("📡 {Device} offline", ["b.gone_one"], [["b.gone_one", "Missing"]]), "📡 Gone one offline\nMissing"),
    (("🔓 Entrance unlocked: lock it", ["l.e"], [["l.e", ""]], "", "for 10min"), "🔓 Entrance unlocked for 10min: lock it"),
    (("♨️ Spa pump tripped: check it", ["b.o1", "b.o2"], [["b.o1", ""]]), "♨️ Spa pump tripped: check it\nOverheating"),
    (("📡 {Device} offline: check it", ["b.h"], [["b.h", ""]], "", "for 10min"),
     "📡 Hub: upstairs offline for 10min: check it"),
    (("🔓 {Device} unlocked: lock it", ["l.k"], [["l.k", ""]]), "🔓 Lock unlocked: lock it"),
    (("📡 {Device} offline in {Room}: check it", ["b.k"], [["b.k", ""]]), "📡 Kitchen Leak offline in Room: check it"),
    (("🔧 {Leak sensor} moved: put it back", ["b.k", "b.l"], []), "🔧 Leak sensor moved: put it back"),
])
def test_an_alert_names_its_device_and_never_says_how_long_after_the_action(got, line):
    assert said(*got) == line


def test_the_name_of_a_problem_is_the_same_however_long_it_lasts():
    names = {headline(said("🔓 Entrance unlocked: lock it", ["l.e"], [["l.e", ""]], "", lasted))
             for lasted in ("", "for 10min", "for 1h 15min", "for 1d 2h", "since 17:30")}
    assert names == {"Entrance unlocked: lock it"}
