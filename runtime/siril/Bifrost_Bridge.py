#!/usr/bin/env python3
"""Bifrost Bridge launcher for Siril 1.4+ Scripts menu.

Install via `npm run siril:install` (copies into Siril's user scripts directory).
Running this script from Siril's Scripts -> Python Scripts menu starts the live
Bifrost Siril GUI Bridge on ~/.bifrost/siril/instances/1.sock without blocking Siril.
"""

import os
import runpy
import sys

# Installed by tooling/siril/install.mjs; falls back to env or relative repo path.
BIFROST_BRIDGE_PATH = os.environ.get("BIFROST_SIRIL_BRIDGE") or "__BIFROST_BRIDGE_PATH__"


def _resolve_bridge() -> str:
    if BIFROST_BRIDGE_PATH and BIFROST_BRIDGE_PATH != "__BIFROST_BRIDGE_PATH__" and os.path.isfile(BIFROST_BRIDGE_PATH):
        return BIFROST_BRIDGE_PATH
    here = os.path.dirname(os.path.abspath(__file__))
    sibling = os.path.join(here, "bifrost_siril_bridge.py")
    if os.path.isfile(sibling):
        return sibling
    raise FileNotFoundError(
        "bifrost_siril_bridge.py not found. Set BIFROST_SIRIL_BRIDGE or run `npm run siril:install`."
    )


if __name__ == "__main__":
    bridge_path = _resolve_bridge()
    bridge_dir = os.path.dirname(bridge_path)
    if bridge_dir not in sys.path:
        sys.path.insert(0, bridge_dir)
    runpy.run_path(bridge_path, run_name="__main__")
