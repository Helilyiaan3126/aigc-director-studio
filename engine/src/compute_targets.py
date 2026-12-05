"""Compute target discovery and shot routing."""
import time
from urllib.parse import urlsplit

from autodl_power import AUTODL_MANAGER, _comfy_get_json, mask_host, probe_comfy_queue_busy

_LOCAL_PROBE_CACHE: dict[str, tuple[float, bool, bool | None]] = {}
_LOCAL_PROBE_TTL = 10.0
_TARGET_LABELS = {
    "local:video": "本机显卡 · 视频 (8188)",
    "local:image": "本机显卡 · 生图 (8189)",
    "cloud:primary": "云端 · 主实例",
    "cloud:backup": "云端 · 备用实例",
}


def _display_host(url: str, *, local: bool) -> str:
    if not url:
        return ""
    if local:
        parts = urlsplit(url)
        return parts.netloc or url
    return mask_host(url)


def local_gpu_enabled(cfg):
    raw = cfg.get("FEATURE_LOCAL_GPU")
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, str) and raw.strip():
        return raw.strip().lower() in ("1", "true", "yes", "on")
    return cfg.get("STUDIO_EDITION", "friend") == "pro"


def local_url(cfg, target):
    if not local_gpu_enabled(cfg):
        return ""
    kind = target.removeprefix("local:").upper()
    return cfg.get(f"LOCAL_COMFY_{kind}_URL", "")


def static_url(cfg, slot):
    return cfg.get(f"REMOTE_COMFY_{slot.upper()}_URL", "")


def cloud_slots(cfg):
    names = {"primary": None, "backup": None}
    managed = dict(AUTODL_MANAGER.configured_slots(cfg)) if cfg.get("AUTODL_TOKEN") else {}
    names.update(managed)
    return sorted((s for s in names if s in managed or static_url(cfg, s)),
                  key=lambda s: s != cfg.get("AUTODL_PREFERRED_SLOT", "primary"))


def resolve_shot_target(shot, profile, cfg):
    target = shot.get("compute_target") or shot.get("target") or "auto"
    slots = cloud_slots(cfg)

    def available(value):
        if value in ("local:video", "local:image"):
            return bool(local_url(cfg, value))
        return value == "cloud:auto" and bool(slots) or value in ["cloud:" + s for s in slots]

    if target != "auto":
        if not available(target):
            raise ValueError(f"计算目标未配置或无效: {target}")
        return target
    default = profile.get("default_target") or "cloud:auto"
    local_on = local_gpu_enabled(cfg)
    if slots and not local_on and default.startswith("local:"):
        return "cloud:auto"
    if available(default):
        return default
    if not slots and local_on:
        kind = "image" if shot.get("media_type", profile.get("kind")) == "image" else "video"
        for name in (kind, "image", "video"):
            if local_url(cfg, "local:" + name):
                return "local:" + name
    return "cloud:auto"


def list_compute_targets(cfg, *, probe=False, active_lanes=None):
    edition = cfg.get("STUDIO_EDITION", "friend")
    local_on = local_gpu_enabled(cfg)
    targets = []
    cloud = AUTODL_MANAGER.get_public_status(cfg, refresh=probe, cached_only=not probe)
    managed = {row["slot"]: row for row in cloud["slots"]}
    now = time.monotonic()
    for lane in ["local:video", "local:image"] + ["cloud:" + s for s in dict.fromkeys(["primary", "backup", *managed])]:
        local = lane.startswith("local:")
        slot = lane.split(":")[1]
        url = local_url(cfg, lane) if local else static_url(cfg, slot)
        if local and not local_on:
            continue
        row = dict({} if local else managed.get(slot, {}))
        configured = bool(url or row)
        row.update(
            id=lane,
            label=row.get("label") or _TARGET_LABELS.get(lane, f"云端 · {slot}"),
            kind="local" if local else "cloud",
            mediaScope=(slot if local else "all"),
            configured=configured,
            available=configured,
            busy=lane in (active_lanes or ()),
        )
        if not local:
            row["slot"] = slot
        if url:
            if not row.get("maskedHost"):
                row["maskedHost"] = _display_host(url, local=local)
            if local:
                cached = _LOCAL_PROBE_CACHE.get(url)
                if probe or cached is None or (now - cached[0] >= _LOCAL_PROBE_TTL):
                    status, _ = _comfy_get_json(url, "/system_stats", {}, timeout=1)
                    ready = 200 <= status < 300
                    qbusy = probe_comfy_queue_busy(url, {}, timeout=1) if ready else None
                    _LOCAL_PROBE_CACHE[url] = (now, ready, qbusy)
                else:
                    _, ready, qbusy = cached
                row["comfyReady"] = ready
                row["reachable"] = ready
                row["online"] = ready
                row["queueBusy"] = qbusy
            elif probe:
                status, _ = _comfy_get_json(url, "/system_stats", cfg)
                ready = 200 <= status < 300
                row["comfyReady"] = ready
                row["reachable"] = ready
                row["online"] = ready
                row["queueBusy"] = probe_comfy_queue_busy(url, cfg) if ready else None
        if "reachable" not in row and row.get("comfyReady") is not None:
            row["reachable"] = bool(row["comfyReady"])
            row["online"] = bool(row["comfyReady"])
        row["busy"] |= bool(row.get("queueBusy"))
        targets.append(row)
    return dict(
        edition=edition,
        features={"localGpu": local_on},
        concurrencyMode=cloud["concurrencyMode"],
        preferredSlot=cloud["preferredSlot"],
        targets=targets,
    )
