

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

    def __init__(self, down=False):
        self.down = down

    def __call__(self, name, args, partial=False):
        from vesta_shared.ha_client import HAError
        if name == "ha_config_list_helpers":
            return {"helpers": [{"id": "made_on_screen", "name": "Made on screen", "min": 1, "max": 9}]
                    if args["helper_type"] == "input_number" else []}
        if name == "ha_get_overview":
            if self.down:
                raise HAError("down")
            return {"domain_stats": {"all": {"entities": [{"entity_id": e} for e in self.STATES]}}}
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
    # a schedule's hours are not in its state: never handed on as one that never runs
    assert p.schedules() == [] and not p.has("example")
    # the villa's system not answering later: the last copy, never the shipped value
    later = live_params(_client(_Villa(down=True)), store, max_age_minutes=0, defaults={"reask_minutes": 0})
    assert later.behaviour("reask_minutes") == 20
