"""The in-memory stand-in for the agent's read-only Home Assistant client (vesta_shared.ha_client.McpClient).

⚠️ ONE STAND-IN, HELD TO THE REAL ONE (architecture review, 2026-10-07): five test files each wrote a `Reader`
that differed only in the tools listed and a camera's picture. tests/test_fakes.py fails when this stops having
the real client's methods with the same parameters.

    FakeHA()                                        # no tools
    FakeHA(tools=[{"name": "ha_get_state", "annotations": {"readOnlyHint": True}}])
    FakeHA(tools=..., images={"camera.lounge": "SlBFRw=="}, answers={"ha_get_state": "{}"})

`calls` records each tool called through the session (name, arguments).
"""
from __future__ import annotations

READ_ONLY = {"readOnlyHint": True}


class _Session:
    def __init__(self, ha: "FakeHA"):
        self.ha = ha
        self.server_info = {"name": "ha-mcp", "version": ha.version}

    def list_tools(self) -> list[dict]:
        return list(self.ha.tools)

    def call_raw(self, name: str, args: dict) -> dict:
        self.ha.calls.append((name, dict(args or {})))
        img = self.ha.images.get((args or {}).get("entity_id")) if name == "ha_get_camera_image" else None
        if img:
            return {"content": [{"type": "image", "data": img, "mimeType": "image/jpeg"}]}
        return {"content": [{"type": "text", "text": self.ha.answers.get(name, "{}")}]}


class FakeHA:
    def __init__(self, tools=(), images: dict[str, str] | None = None, answers: dict[str, str] | None = None,
                 states: dict[str, dict] | None = None, version: str = "8.6.0", pipeline: dict | None = None,
                 rules: list[dict] | None = None, traces: dict[str, list[dict]] | None = None,
                 history: dict[str, list[dict]] | None = None, entries: dict[str, dict] | None = None):
        self.tools, self.images, self.answers = list(tools), dict(images or {}), dict(answers or {})
        self._states, self.version, self.calls = dict(states or {}), version, []
        self.mcp = _Session(self)
        self.pipeline = pipeline                # the villa's voice settings (None: it has none)
        # the villa's rules naming a text (rules_mentioning) and each automation's runs: [{run_id, start, actions}]
        self.rules, self.traces = list(rules or []), dict(traces or {})
        # each entity's recorded rows with their attributes, as ha_get_history gives them (minimal_response false)
        self.history = dict(history or {})
        # the registry rows ha_get_entity gives ({entity_id: {platform, unique_id, ...}})
        self.entries = dict(entries or {})

    def states(self, entity_ids=None) -> dict[str, dict]:
        return {e: s for e, s in self._states.items() if entity_ids is None or e in entity_ids}

    def entity_entries(self, entity_ids) -> list[dict]:
        return [{"entity_id": e, **self.entries[e]} for e in entity_ids if e in self.entries]

    def not_found(self, entity_ids) -> set[str]:
        """The ids the villa does not have: every one this stand-in holds no state for."""
        return {e for e in entity_ids if e not in self._states}

    def all_entity_ids(self, fresh: bool = False) -> list[str]:
        return sorted(self._states)

    def rules_mentioning(self, texts) -> list[dict]:
        return [dict(r) for r in self.rules]

    def tool(self, name: str, args: dict, partial: bool = False):
        """ha_get_automation_traces as ha-mcp answers it: a rule's runs listed, or one run's steps (`run_id`); and
        ha_get_history of the rows given (`history`), in one page."""
        self.calls.append((name, dict(args or {})))
        if name == "ha_get_history":
            rows = self.history.get(args.get("entity_ids"), [])
            return {"entities": [{"entity_id": args.get("entity_ids"), "states": list(rows), "has_more": False}]}
        if name != "ha_get_automation_traces":
            return {}
        runs = self.traces.get(args.get("automation_id"), [])
        if args.get("run_id"):
            run = next((r for r in runs if r["run_id"] == args["run_id"]), None)
            return {"action_trace": run["actions"]} if run else {}
        return {"traces": [{"run_id": r["run_id"], "timestamp": {"start": r["start"], "finish": r.get("finish")}} for r in runs]}

    def voice_pipeline(self) -> dict | None:
        return dict(self.pipeline) if self.pipeline else None

    def tool_content(self, name: str, args: dict) -> list[dict]:
        return self.mcp.call_raw(name, args).get("content", [])


def tool(name: str, read_only: bool = True, **schema) -> dict:
    """A tool as HA MCP lists it: read-only unless said otherwise, its arguments when given."""
    t = {"name": name, "annotations": dict(READ_ONLY) if read_only else {"destructiveHint": True}}
    if schema:
        t["inputSchema"] = {"type": "object", "properties": {k: {"type": v} for k, v in schema.items()}}
    return t
