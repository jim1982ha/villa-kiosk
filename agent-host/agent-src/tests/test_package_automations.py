"""An automation kept in a package file is read like one made on screen (owner's villa, 2026-12-31: its critical devices
list could not be read once its automation had moved to a package). Synthetic villa; ids invented."""
import json

import pytest

from vesta_agent.tool_access import fm_default, group_of
from vesta_shared.ha_client import HAError, McpClient
from vesta_shared.read_guard import read_only_refusal

CFG = {"id": "17", "alias": "x", "use_blueprint": {"path": "vesta/critical_watchdog.yaml", "input": {}}}


class Session:
    """The villa's system: automation.on_screen in its editor, automation.packaged in a package file."""
    def __init__(self):
        self.calls = []

    def call_raw(self, name, args):
        self.calls.append(name)
        if name == "ha_config_get_automation":
            if args["identifier"] != "automation.on_screen":
                return {"isError": True, "content": [{"type": "text", "text": "not found"}]}
            body = {"success": True, "config": {"id": "1", "alias": "y"}}
        elif name == "ha_config_get_yaml":
            body = {"success": True, "matches": [{"file": "packages/a.yaml", "parsed": [CFG]},
                                                 {"file": "packages/b.yaml", "parsed": {"not": "a list"}}]}
        else:
            raise AssertionError(name)
        return {"content": [{"type": "text", "text": json.dumps(body)}]}


def test_an_automation_is_read_wherever_the_villa_keeps_it(monkeypatch):
    s = Session()
    c = McpClient(session=s)
    monkeypatch.setattr(c, "states", lambda ids=None: {e: {"attributes": {"id": {"automation.packaged": "17"}.get(e, "99")}}
                                                      for e in ids})
    assert c.automation_config("automation.on_screen")["alias"] == "y" and "ha_config_get_yaml" not in s.calls
    assert c.automation_config("automation.packaged") == CFG
    with pytest.raises(HAError):
        c.automation_config("automation.nowhere")
    assert s.calls.count("ha_config_get_yaml") == 1
    # the files read, they are asked first: no refused request for each automation kept there
    asked = s.calls.count("ha_config_get_automation")
    assert c.automation_config("automation.packaged") == CFG and s.calls.count("ha_config_get_automation") == asked
    assert c.automation_config("automation.on_screen")["alias"] == "y"


def test_only_the_automations_and_schedules_of_the_package_files_may_be_read():
    ok = {"yaml_path": "automation", "file": "packages/*.yaml", "include_content": False, "include_parsed": True}
    assert read_only_refusal("ha_config_get_yaml", ok) is None
    assert read_only_refusal("ha_config_get_yaml", {**ok, "yaml_path": "schedule"}) is None
    for bad in ({**ok, "file": "secrets.yaml"}, {**ok, "yaml_path": "http"}, {"yaml_path": "automation"}):
        assert read_only_refusal("ha_config_get_yaml", bad), bad


def test_the_facility_manager_has_the_package_automations_only_with_the_other_automations():
    assert group_of("ha_config_get_yaml") == group_of("ha_config_get_automation")
    assert not fm_default(group_of("ha_config_get_yaml"))
