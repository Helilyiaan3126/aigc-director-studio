import json
import os
import sys
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
REMOTE_KEYS = ("REMOTE_COMFY_PRIMARY_URL", "REMOTE_COMFY_BACKUP_URL", "REMOTE_COMFY_TOKEN", "REMOTE_COMFY_AUTH_HEADER")
AUTODL_KEYS = (
    "AUTODL_TOKEN",
    "AUTODL_API_HOST",
    "AUTODL_PRIMARY_INSTANCE_UUID",
    "AUTODL_BACKUP_INSTANCE_UUID",
)


def configure_console():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="backslashreplace")


def load_engine_config():
    config_path = ROOT / "engine_config.json"
    if not config_path.is_file():
        config_path = ROOT / "engine_config.example.json"
    cfg = json.loads(config_path.read_text(encoding="utf-8").lstrip("\ufeff"))
    env = {}
    for path in (ROOT.parent / ".env.local", ROOT / ".env.local"):
        if path.is_file():
            for line in path.read_text(encoding="utf-8").lstrip("\ufeff").splitlines():
                key, sep, value = line.strip().partition("=")
                if sep and not key.startswith("#"):
                    value = value.strip()
                    if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
                        value = value[1:-1]
                    env[key.strip()] = value
    env.update(os.environ)
    for key in REMOTE_KEYS:
        cfg[key] = (env.get(key) or cfg.get(key) or "").strip()
    for key in AUTODL_KEYS:
        cfg[key] = (env.get(key) or cfg.get(key) or "").strip()
    cfg["AUTODL_API_HOST"] = cfg["AUTODL_API_HOST"] or "www.autodl.art"
    raw_idle = str(env.get("AUTODL_IDLE_SHUTDOWN_MINUTES") or cfg.get("AUTODL_IDLE_SHUTDOWN_MINUTES") or "20").strip()
    try:
        cfg["AUTODL_IDLE_SHUTDOWN_MINUTES"] = max(0, int(raw_idle))
    except ValueError:
        cfg["AUTODL_IDLE_SHUTDOWN_MINUTES"] = 20
    cfg.setdefault("host", "127.0.0.1")
    cfg["port"] = int(env.get("H3_ENGINE_PORT") or cfg.get("port", 8199))
    return cfg


def endpoint_status(cfg):
    result = {}
    for slot in ("primary", "backup"):
        url = cfg[f"REMOTE_COMFY_{slot.upper()}_URL"]
        host = urlsplit(url).hostname if url else ""
        result[slot] = {"configured": bool(url), "host": (host[:1] + "***") if host else ""}
    return result

