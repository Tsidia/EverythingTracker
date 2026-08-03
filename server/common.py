import os
import json
import copy
from pathlib import Path

APP_NAME = "EverythingTracker"
APPDATA = Path(os.environ.get("APPDATA", Path.home())) / APP_NAME
APPDATA.mkdir(parents=True, exist_ok=True)

CONFIG_PATH = APPDATA / "config.json"
# The tracker's actual content: days, mind map, settings. One JSON blob, the
# same shape as the web app's export files, so a backup and the server store
# are interchangeable.
DATA_PATH = APPDATA / "data.json"
# The web UI's access key, kept out of config.json so that exporting or sharing
# a config never leaks it, and so rewriting config cannot lose it.
UI_KEY_PATH = APPDATA / "ui.key"
# Paired-device session tokens, same reasoning: never part of config.json.
SESSIONS_PATH = APPDATA / "sessions.json"

DEFAULT_CONFIG = {
    # Fixed so the UI's address never changes and can be bookmarked. Below
    # 49152, which is where Windows starts handing out ephemeral ports, so it
    # will not be taken at random by something else.
    "ui_port": 47822,
    # Off means the server binds loopback only. On means it also listens on
    # the LAN so phones and other computers can reach the tracker; those
    # devices authenticate by pairing, never by default.
    "lan_enabled": False,
    # The mDNS hostname the Tsidia hub advertises: <hub_name>.local. One name
    # serves every Tsidia app on this machine, so it is a machine-level choice
    # that happens to live in each app's config.
    "hub_name": "tsidia",
    # Register a log-in scheduled task so the tracker is reachable from other
    # devices without having to launch it first.
    "run_at_login": False,
}


def _merge_defaults(cfg):
    merged = copy.deepcopy(DEFAULT_CONFIG)
    for k, v in cfg.items():
        merged[k] = v
    return merged


def load_config():
    if not CONFIG_PATH.exists():
        return copy.deepcopy(DEFAULT_CONFIG)
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            return _merge_defaults(json.load(f))
    except Exception:
        return copy.deepcopy(DEFAULT_CONFIG)


def save_config(cfg):
    with open(CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)
