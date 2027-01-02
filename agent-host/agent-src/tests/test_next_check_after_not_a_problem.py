"""After "Not a problem", an alert whose automation sends no all-clear is told again by its next check or event (owner,
2027-01-02: "it make sense that the next check (ie: the next schedule) is still reporting it"): a new alert, a new
number. Its automation starting again (a restart, a save) is no check. One that says when it is over stays quiet until
then. One case per row of the table the owner confirmed; the desk's look runs in between, the problem still there."""
# ruff: noqa: F811  (a fixture taken as an argument)
from __future__ import annotations

from datetime import timedelta

import pytest

from test_alert_card_runs import BOT, CONTEXT_KEY, FM_CHAT, GROUP, OWNER, agent, rule, run  # noqa: F401  (agent: fixture)
from test_alert_desk import T0, Claims, desk, event, store  # noqa: F401  (store: fixture)

THERE = "{{ is_state('sensor.example', 'bad') }}"
DAY = 24 * 60
SCHEDULE = dict(blueprint="critical_schedule", rule="automation.example_pump", entities=("sensor.example_power",))
RELAY = dict(blueprint="critical_schedule", rule="automation.example_relay", entities=("switch.example_relay",))
DOG = dict(blueprint="critical_watchdog", rule="automation.example_watchdog", entities=("lock.example",))
DOOR = dict(blueprint="critical_condition", rule="automation.example_door", entities=("lock.example",))


class Life:
    """One alert's villa: what its automation says at a minute, the desk's look every 30 minutes up to it."""

    def __init__(self, store):
        self.store, self.ha, self.at = store, Claims([(T0, "true")]), 0

    def says(self, minute, run_no, **said):
        while self.at + 30 < minute:
            self.at += 30
            self.ha.now = T0 + timedelta(minutes=self.at)
            desk.tick(self.store, self.ha.now, client=self.ha)
        self.at = minute
        return desk.intake(self.store, event(**{"started": run_no, "claim": THERE, "priority": "P2", **said}),
                           T0 + timedelta(minutes=minute), occupancy_reader=lambda: "occupied")

    def not_a_problem(self, iid):
        self.at += 5
        desk.reply(self.store, iid, "not_a_problem", "owner", T0 + timedelta(minutes=self.at), name="Owner")


def is_a_new_alert(store, res, *before):
    assert res["decision"] == "new" and res["send"] and res["incident_id"] not in before, res
    assert res["ha_messages"][0]["incident_id"] == res["incident_id"]
    assert not store.incident(res["incident_id"])["closed_at"] and all(store.incident(i)["closed_at"] for i in before)


@pytest.mark.parametrize("every, said", [
    pytest.param(DAY, dict(SCHEDULE, reason="overdue_run"), id="daily: a pump not run"),
    pytest.param(DAY, dict(blueprint="audit_config_integrity", rule="automation.example_integrity",
                           entities=("automation.example_off",)), id="daily: an automation off"),
    pytest.param(7 * DAY, dict(blueprint="critical_battery", rule="automation.example_battery",
                               entities=("sensor.example_battery",)), id="weekly: a low battery"),
    pytest.param(7 * DAY, dict(blueprint="audit_registry_hygiene", rule="automation.example_rooms", started="lamp",
                               entities=("light.example_lamp",)), id="weekly: a wrong room, always the same run"),
    pytest.param(6 * 60, dict(SCHEDULE, reason="stopped_early", sent=True), id="two schedules in a day"),
    pytest.param(3 * 60, dict(RELAY, reason="switched_off", sent=True), id="a relay off in its schedule"),
    pytest.param(2 * 60, dict(DOG, sent=True), id="a device offline"),
    pytest.param(60, dict(SCHEDULE, reason="power_drop", sent=True), id="main power lost"),
])
def test_the_next_check_or_event_is_a_new_alert_each_time(store, every, said):
    villa, seen = Life(store), []
    for n in range(3):                                           # "Not a problem" each time: told again each time
        res = villa.says(n * every, 100 + n, **said)
        is_a_new_alert(store, res, *seen)
        seen.append(res["incident_id"])
        villa.not_a_problem(res["incident_id"])


@pytest.mark.parametrize("said", [SCHEDULE, RELAY, DOG], ids=["a pump", "a relay", "a device offline"])
def test_a_restart_or_a_save_says_nothing_and_the_next_event_is_still_told(store, said):
    villa = Life(store)
    first = villa.says(0, 1, **said, sent=True)["incident_id"]
    villa.not_a_problem(first)
    for minute in (40, 300, 2 * DAY):
        res = villa.says(minute, minute, **said, sent=False)
        assert (res["incident_id"], res["send"], res.get("ha_messages")) == (first, [], None), res
    assert len(store.incidents(open_only=False)) == 1
    is_a_new_alert(store, villa.says(2 * DAY + 60, 9999, **said, sent=True), first)


@pytest.mark.parametrize("said", [
    pytest.param(dict(DOOR, mode="state", bad_states=["unlocked"], sent=True), id="a door"),
    pytest.param(dict(DOOR, mode="state", bad_states=["unlocked"], sent=True, all_clear=None),
                 id="a door, its blueprint not saved yet"),
    pytest.param(dict(blueprint="critical_binary_trip", rule="automation.example_leak", all_clear=True,
                      entities=("binary_sensor.example_leak",)), id="a leak"),
])
def test_one_that_says_when_it_is_over_stays_quiet_until_then(store, said):
    villa = Life(store)
    first = villa.says(0, 1, **said)["incident_id"]
    villa.not_a_problem(first)
    for minute, run_no in ((40, 1), (300, 1), (600, 2), (3 * DAY, 3)):
        res = villa.says(minute, run_no, **said)
        assert (res["decision"], res["incident_id"], res["send"]) == ("lasting", first, []), res
    villa.says(3 * DAY + 10, 3, **{k: v for k, v in said.items() if k != "sent"}, phase="resolved")
    is_a_new_alert(store, villa.says(3 * DAY + 60, 4, **said), first)


def test_one_whose_all_clear_is_switched_off_is_told_again(store):
    villa, said = Life(store), dict(DOOR, mode="state", bad_states=["unlocked"], sent=True, all_clear=False)
    first = villa.says(0, 1, **said)["incident_id"]
    villa.not_a_problem(first)
    is_a_new_alert(store, villa.says(300, 2, **said), first)


def test_the_next_checks_message_stays_in_both_chats_with_its_buttons(agent):
    said = dict(blueprint="critical_schedule", rule_id="automation.example_pump", priority="P1", reason="overdue_run",
                entities=["sensor.example_power"], label="Example pump has not run", summary="Example pump has not run\nLast run: Monday.")

    def checks(no, *mids):
        for chat, mid in zip((GROUP, FM_CHAT), mids):
            run(agent.on_ha_event("telegram_sent", {"chat_id": chat, "message_id": mid, "bot": BOT,
                                                    CONTEXT_KEY: f"RUN-{no}-opened-None"}))
        rule(agent, "opened", no, None, **said)
    checks(1, 500, 600)
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": "i:1:not_a_problem", "chat_id": GROUP, "user_id": OWNER,
                                                "message": {"message_id": 500, "chat": {"id": GROUP}}, "bot": BOT}))
    checks(2, 501, 601)
    shown = agent.thread.shown(2)
    assert {c: shown[c]["mid"] for c in (GROUP, FM_CHAT)} == {GROUP: 501, FM_CHAT: 601}
    assert not {(GROUP, 501), (FM_CHAT, 601)} & {tuple(d) for d in agent.tg.deleted}
    assert all("Closed" not in shown[c]["text"] and shown[c]["buttons"] for c in (GROUP, FM_CHAT)), shown
