import json
import os
import shutil
import sys
from collections.abc import Mapping
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
LOCAL_COMFY_DEFAULTS = {"video": "http://127.0.0.1:8188", "image": "http://127.0.0.1:8189"}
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


def local_gpu_enabled(cfg: Mapping[str, object]) -> bool:
    return str(cfg.get("FEATURE_LOCAL_GPU", "")).strip().lower() not in ("0", "false", "no", "off")


def _tela_binary(explicit: str) -> str:
    if explicit:
        return os.path.expanduser(explicit)
    bundled = ROOT.parent / ".studio-tools" / "tela" / "bin" / ("tela.exe" if os.name == "nt" else "tela")
    return str(bundled) if bundled.is_file() else shutil.which("tela") or ""


def _tela_models(explicit: str) -> str:
    if explicit:
        return os.path.expanduser(explicit)
    home = Path(os.path.expanduser("~"))
    candidates = (home / ".tela/models", home / "ComfyUI/models", ROOT.parent / ".studio-tools/tela-models")
    return next((str(path) for path in candidates if path.is_dir()), "")


def load_engine_config() -> dict[str, Any]:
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
    for key, default, allowed in (
        ("STUDIO_EDITION", "friend", {"friend", "pro"}),
        ("AUTODL_PREFERRED_SLOT", "primary", {"primary", "backup"}),
        ("AUTODL_CONCURRENCY_MODE", "failover", {"failover", "parallel"}),
    ):
        value = str(env.get(key, cfg.get(key, default))).strip().lower()
        cfg[key] = value if value in allowed else default
    cfg["FEATURE_LOCAL_GPU"] = local_gpu_enabled(env if "FEATURE_LOCAL_GPU" in env else cfg)
    for kind, default_url in LOCAL_COMFY_DEFAULTS.items():
        key = f"LOCAL_COMFY_{kind.upper()}_URL"
        default = default_url if cfg["FEATURE_LOCAL_GPU"] else ""
        raw = str(env.get(key) or cfg.get(key) or "").strip()
        cfg[key + "_EXPLICIT"] = bool(raw)
        if raw.lower() in ("off", "none", "disabled"):
            cfg[key] = ""
        else:
            cfg[key] = (raw or default).rstrip("/")

    def setting(key: str, default: str = "") -> str:
        value = env.get(key, cfg.get(key, default))
        return str(value if value is not None else "").strip()

    try:
        cfg["AUTODL_ERROR_HOLD_MAX_MINUTES"] = max(0, int(setting("AUTODL_ERROR_HOLD_MAX_MINUTES", "60")))
    except ValueError:
        cfg["AUTODL_ERROR_HOLD_MAX_MINUTES"] = 60
    binary = _tela_binary(setting("TELA_BIN")) if cfg["FEATURE_LOCAL_GPU"] else ""
    url = setting("LOCAL_TELA_URL")
    flag = setting("LOCAL_TELA_ENABLED").lower()
    enabled = (cfg["FEATURE_LOCAL_GPU"] and flag not in ("0", "false", "no", "off")
               and url.lower() not in ("off", "none", "disabled")
               and bool(flag in ("1", "true", "yes", "on") or binary or url))
    cfg.update(LOCAL_TELA_ENABLED=enabled, TELA_BIN=binary if enabled else "",
               LOCAL_TELA_URL=(url or "http://127.0.0.1:8765").rstrip("/") if enabled else "",
               TELA_MODELS=_tela_models(setting("TELA_MODELS")) if enabled else "", TELA_EXEC_MODE=setting("TELA_EXEC_MODE", "serve").lower(),
               TELA_VRAM_BUDGET=setting("TELA_VRAM_BUDGET", "auto"), TELA_PIX_FMT=setting("TELA_PIX_FMT", "yuv420p"),
               TELA_PRELOAD_CODECS=setting("TELA_PRELOAD_CODECS", "auto").lower())
    if cfg["TELA_PRELOAD_CODECS"] not in ("auto", "on", "off"):
        cfg["TELA_PRELOAD_CODECS"] = "auto"
    try:
        cfg["TELA_CRF"] = int(setting("TELA_CRF", "16"))
    except ValueError:
        cfg["TELA_CRF"] = 16
    if cfg["TELA_EXEC_MODE"] not in ("serve", "cli"):
        cfg["TELA_EXEC_MODE"] = "serve"
    raw_shared = str(env.get("LOCAL_GPU_SHARED") or cfg.get("LOCAL_GPU_SHARED") or "true").strip().lower()
    cfg["LOCAL_GPU_SHARED"] = raw_shared not in ("0", "false", "no", "off")
    key = "AUTODL_EXTRA_INSTANCES_JSON"
    cfg[key] = env.get(key, cfg.get(key, "[]"))
    cfg.setdefault("host", "127.0.0.1")
    cfg["port"] = int(env.get("H3_ENGINE_PORT") or cfg.get("port", 18199))
    return cfg


def endpoint_status(cfg):
    result = {}
    for slot in ("primary", "backup"):
        url = cfg.get(f"REMOTE_COMFY_{slot.upper()}_URL")
        host = urlsplit(url).hostname if url else ""
        result[slot] = {"configured": bool(url), "host": (host[:1] + "***") if host else ""}
    return result

