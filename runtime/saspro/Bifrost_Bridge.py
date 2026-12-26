#!/usr/bin/env python3
"""Bifrost Bridge launcher for Seti Astro Suite Pro 2.x Scripts menu.

Optional manual launcher (installed via `npm run saspro:install` into SASpro's
user scripts directory). Note that Bifrost also attaches automatically via
`SetiAstroSuitePro --run-script bifrost_saspro_bridge.py` with zero clicks!
"""

import importlib.util
import os
import sys

SCRIPT_NAME = "Bifrost Bridge"
SCRIPT_GROUP = "Bifrost"

# Patched by tooling/saspro/install.mjs; falls back to env or sibling file.
BIFROST_BRIDGE_PATH = os.environ.get("BIFROST_SASPRO_BRIDGE") or "__BIFROST_SASPRO_BRIDGE_PATH__"


def _resolve_bridge() -> str:
    if BIFROST_BRIDGE_PATH and BIFROST_BRIDGE_PATH != "__BIFROST_SASPRO_BRIDGE_PATH__" and os.path.isfile(BIFROST_BRIDGE_PATH):
        return BIFROST_BRIDGE_PATH
    here = os.path.dirname(os.path.abspath(__file__))
    sibling = os.path.join(here, "bifrost_saspro_bridge.py")
    if os.path.isfile(sibling):
        return sibling
    raise FileNotFoundError(
        "bifrost_saspro_bridge.py not found. Set BIFROST_SASPRO_BRIDGE or run `npm run saspro:install`."
    )


def run(ctx):
    bridge_path = _resolve_bridge()
    bridge_dir = os.path.dirname(bridge_path)
    if bridge_dir not in sys.path:
        sys.path.insert(0, bridge_dir)
    spec = importlib.util.spec_from_file_location("_bifrost_saspro_bridge_mod", bridge_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Unable to load bridge module from {bridge_path}")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod.run(ctx)
