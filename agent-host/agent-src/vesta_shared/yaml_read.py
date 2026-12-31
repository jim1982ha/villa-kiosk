"""A YAML file read with the C reader where PyYAML brings it (its published packages do), else the Python one: the same
values, about eight times faster (measured 2026-12-31: 14 settings files 0.17 s, then 0.02 s). For the files every
script run reads: the alert desk starts at each alert and every 5 minutes."""
from __future__ import annotations

import yaml

_LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)


def load(stream):
    """yaml.safe_load, faster."""
    return yaml.load(stream, Loader=_LOADER)  # noqa: S506 — a safe loader either way
