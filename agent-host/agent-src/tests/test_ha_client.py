

def test_the_agents_stream_reader_reads_the_hosts_samples():
    # architecture review 7: one set of samples for both readers (agent-host/tests/sse_samples.py)
    import importlib.util
    import json
    import os
    from helpers import ROOT
    from vesta_shared.ha_client import _sse_last_data
    spec = importlib.util.spec_from_file_location("sse_samples", os.path.join(ROOT, "..", "tests", "sse_samples.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    for raw, want in mod.SAMPLES:
        assert json.loads(_sse_last_data(raw)) == want


class _Villa:
    """ha-mcp's answers for a villa with one helper made on screen, the others written in its package files."""
    STATES = {
        "input_number.vesta_reask_minutes": ("20.0", {"min": 0, "max": 240, "unit_of_measurement": "min",
                                                      "friendly_name": "VESTA reminder after"}),
        "input_number.electricity_tariff_kwh": ("1700.0", {"min": 0, "max": 9999, "unit_of_measurement": "EUR/kWh"}),
        "input_number.made_on_screen": ("3.0", {"min": 1, "max": 9}),
        "schedule.example_pump_expected_runtime": ("off", {}),
        "light.example": ("on", {}),
    }

    HOURS = {"name": "Example pump", "monday": [{"from": "08:00:00", "to": "10:30:00"}]}

    def __init__(self, down=False, files="read"):
        self.down, self.files = down, files

    def __call__(self, name, args, partial=False):
        from vesta_shared.ha_client import HAError
        if name == "ha_config_list_helpers":
            return {"helpers": [{"id": "made_on_screen", "name": "Made on screen", "min": 1, "max": 9}]
                    if args["helper_type"] == "input_number" else []}
        if name == "ha_get_overview":
            if self.down:
                raise HAError("down")
            return {"domain_stats": {"all": {"entities": [{"entity_id": e} for e in self.STATES]}}}
        if name == "ha_config_get_yaml":
            assert args["yaml_path"] == "schedule"
            if self.files != "read":
                raise HAError(self.files)
            return {"matches": [{"file": "packages/a.yaml", "parsed": {"example_pump_expected_runtime": self.HOURS}}]}
        assert name == "ha_get_state", name
        return {"states": {e: {"entity_id": e, "state": self.STATES[e][0], "attributes": self.STATES[e][1]}
                           for e in args["entity_id"]}}


def _client(villa):
    from vesta_shared.ha_client import McpClient
    c = McpClient("http://example.invalid")
    c.tool = villa
    return c


def test_a_setting_written_in_a_package_file_is_the_villas_as_one_made_on_screen(tmp_path):
    # 2027-01-01: the owner's "VESTA reminder after" and tariff, written in files, were read by nobody
    from vesta_shared.params import live_params
    from vesta_shared.store import Store
    store = Store(str(tmp_path / "s.sqlite"))
    p = live_params(_client(_Villa()), store, defaults={"reask_minutes": 0})
    assert p.behaviour("reask_minutes") == 20
    assert p.villa_setting("reask_minutes") == {"entity_id": "input_number.vesta_reask_minutes", "value": 20, "min": 0,
                                                "max": 240}
    assert p.tariff() == (1700.0, "EUR") and p.number("made_on_screen") == 3
    assert [h["entity_id"] for h in p.helpers].count("input_number.made_on_screen") == 1
    # the villa's system not answering later: the last copy, never the shipped value
    later = live_params(_client(_Villa(down=True)), store, max_age_minutes=0, defaults={"reask_minutes": 0})
    assert later.behaviour("reask_minutes") == 20


def test_a_schedule_written_in_a_package_file_is_read_with_its_hours(tmp_path):
    # 2027-01-01: every pump of the owner's villa read "No schedule linked to it.", its seven schedules in a file
    from vesta_shared.knowledge_pack import build_pack
    from vesta_shared.params import live_params
    from vesta_shared.store import Store
    from vesta_shared.timeutil import schedule_hours_per_day
    p = live_params(_client(_Villa()), Store(str(tmp_path / "s.sqlite")))
    hours = schedule_hours_per_day(p.schedule("example_pump_expected_runtime"))
    assert hours["monday"] == 2.5 and hours["tuesday"] == 0
    pack = build_pack({"entities": [{"entity_id": "sensor.example_pump_power", "name": "Example pump power",
                                     "unit_of_measurement": "W", "device_class": "power", "state_class": "measurement"}]},
                      p.helpers, {})
    (pump,) = [a for a in pack.assets.values()]
    assert pump["schedule"] == "schedule.example_pump_expected_runtime"


def test_files_that_cannot_be_read_never_lose_the_other_settings(tmp_path):
    from vesta_shared.params import live_params
    from vesta_shared.store import Store
    # a villa whose ha-mcp has no such tool: its other settings, and no schedule without its hours
    p = live_params(_client(_Villa(files="ha_config_get_yaml failed: Unknown tool")), Store(str(tmp_path / "a.sqlite")))
    assert p.number("made_on_screen") == 3 and p.schedules() == []
    # a read that failed this once: the last whole copy
    store = Store(str(tmp_path / "b.sqlite"))
    live_params(_client(_Villa()), store)
    assert live_params(_client(_Villa(files="ha-mcp unreachable (TimeoutError)")), store, max_age_minutes=0).schedules()
