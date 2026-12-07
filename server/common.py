import os
import sys
import json
import copy
import shutil
import time
from pathlib import Path

APP_NAME = "EverythingTracker"
APPDATA = Path(os.environ.get("APPDATA", Path.home())) / APP_NAME
APPDATA.mkdir(parents=True, exist_ok=True)
# Where the packaged exe unpacks itself; must match runtime_tmpdir in
# EverythingTracker.spec. Local rather than roaming: it is runtime files,
# unpacked afresh on every launch.
RUNTIME_DIR = Path(os.environ.get("LOCALAPPDATA", Path.home())) / APP_NAME / "runtime"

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


def sweep_stale_runtimes():
    """Delete unpack folders that earlier copies of the exe left behind.

    The exe unpacks under RUNTIME_DIR rather than %TEMP% because Storage Sense
    and Disk Cleanup delete unlocked files from %TEMP% while the server is
    still running from them. That cleanup also cleared the folders of copies
    killed before they could remove their own (shutdown, Task Manager); out
    of %TEMP%, that job is ours.

    A folder is in use exactly while a running copy has its Python DLL loaded
    from it, and Windows refuses to delete a loaded DLL, so deleting that DLL
    first is the test: refused means live, and the folder is left alone.
    Folders changed in the last ten minutes are skipped too, in case another
    copy is still unpacking and has not loaded its DLL yet.
    """
    if not getattr(sys, "frozen", False):
        return
    mine = Path(sys._MEIPASS).resolve()
    if mine.parent != RUNTIME_DIR.resolve():
        return  # unpacked somewhere else, so these are not our folders to judge
    cutoff = time.time() - 600
    for folder in RUNTIME_DIR.glob("_MEI*"):
        try:
            if folder.resolve() == mine or not folder.is_dir():
                continue
            if folder.stat().st_mtime > cutoff:
                continue
            for dll in folder.glob("python3*.dll"):
                if dll.stem != "python3":  # the versioned one, e.g. python314
                    dll.unlink()
        except OSError:
            continue
        shutil.rmtree(folder, ignore_errors=True)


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
