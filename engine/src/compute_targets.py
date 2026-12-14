"""Compute target discovery and shot routing."""
import os
import time
from collections.abc import Collection
from typing import Any
from urllib.parse import urlsplit

import local_hardware
from autodl_power import AUTODL_MANAGER, _comfy_get_json, manual_only_slots, mask_host, probe_comfy_queue_busy
from engine_settings import LOCAL_COMFY_DEFAULTS, local_gpu_enabled
from local_hardware import has_tela_bin as _has_tela_bin

_LOCAL_PROBE_CACHE: dict[str, tuple[float, bool, bool | None]] = {}
_LOCAL_PROBE_TTL = 10.0
_TELA_CACHE: dict[str, tuple[float, int, dict[str, Any]]] = {}
_TARGET_LABELS = {
    "local:tela": "本机显卡 · Tela 独立引擎 (无 ComfyUI)",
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


def local_url(cfg: dict[str, Any], target: str) -> str:
    if not local_gpu_enabled(cfg):
        return ""
    if target == "local:tela":
        return cfg.get("LOCAL_TELA_URL", "") if cfg.get("LOCAL_TELA_ENABLED") else ""
    kind = target.removeprefix("local:")
    return cfg.get(f"LOCAL_COMFY_{kind.upper()}_URL", LOCAL_COMFY_DEFAULTS.get(kind, ""))


def tela_available(cfg: dict[str, Any]) -> bool:
    return bool(local_gpu_enabled(cfg) and cfg.get("LOCAL_TELA_ENABLED")
                and (local_url(cfg, "local:tela") or _has_tela_bin(cfg)))


def static_url(cfg, slot):
    return cfg.get(f"REMOTE_COMFY_{slot.upper()}_URL", "")


def cloud_slots(cfg, *, include_manual=True):
    names = {"primary": None, "backup": None}
    managed = dict(AUTODL_MANAGER.configured_slots(cfg)) if cfg.get("AUTODL_TOKEN") else {}
    names.update(managed)
    manual = set() if include_manual else manual_only_slots(cfg)
    return sorted((s for s in names if s not in manual and (s in managed or static_url(cfg, s))),
                  key=lambda s: s != cfg.get("AUTODL_PREFERRED_SLOT", "primary"))


def _local_comfy_fallback(cfg: dict[str, Any], kind: str) -> str:
    target = "local:" + kind
    url = local_url(cfg, target)
    key = f"LOCAL_COMFY_{kind.upper()}_URL"
    # An explicit URL may be the same as the built-in loopback default.
    explicit = cfg.get(key + "_EXPLICIT", key in cfg) or url != LOCAL_COMFY_DEFAULTS[kind]
    if url and (explicit or _comfy_get_json(url, "/system_stats", {}, timeout=1)[0] == 200):
        return target
    raise ValueError("当前未配置云端 Token，且本机未检测到运行中的 ComfyUI (8188/8189)；请改用本机 Tela 工作流或配置云端 Token")


def resolve_target_chain(shot: dict[str, Any], profile: dict[str, Any], cfg: dict[str, Any]) -> list[str]:
    requested = shot.get("compute_target") or shot.get("target") or "auto"
    tela = profile.get("backend") == "tela"
    slots = cloud_slots(cfg)
    auto_slots = cloud_slots(cfg, include_manual=False)
    if (requested == "local:tela" and profile.get("backend") not in (None, "tela")
            or tela and requested in ("local:video", "local:image")):
        raise ValueError("Tela 工作流与计算目标不匹配")
    if requested == "auto" and not slots and not tela:
        kind = "image" if shot.get("media_type", profile.get("kind")) == "image" else "video"
        return [_local_comfy_fallback(cfg, kind)]

    prefer_local = False
    if (tela and requested == "auto") or requested == "local:tela":
        reason = "本机 GPU 已关闭。"
        if local_gpu_enabled(cfg):
            reason = local_hardware.tela_disabled_reason(
                local_hardware.get_local_hardware(), local_hardware.get_local_tela_status(cfg), profile,
                allow_weak=os.environ.get("H3_ALLOW_WEAK_LOCAL_GPU") == "1",
            )
        prefer_local = not reason and tela_available(cfg)
        if requested == "local:tela" or not slots:
            if not prefer_local:
                raise ValueError(reason or "本机 Tela 未启用或未配置")
            return ["local:tela"]

    def available(target: str) -> bool:
        if target in ("local:video", "local:image"):
            return not tela and bool(local_url(cfg, target))
        if target == "cloud:auto":
            return bool(auto_slots)
        return target.startswith("cloud:") and target[6:] in slots

    if requested != "auto":
        if not available(requested):
            raise ValueError(f"计算目标未配置或无效: {requested}")
        return [requested]

    default = profile.get("default_target") or "cloud:auto"
    chain = profile.get("target_chain") or [default]
    candidates = [target for target in chain if available(target)]
    if not candidates and auto_slots and (tela or not profile.get("target_chain")):
        candidates.append("cloud:auto")
    if prefer_local:
        # Keep the profile's cloud failover policy (including the 1080p quality slot).
        candidates.insert(0, "local:tela")
    if candidates:
        return candidates
    raise ValueError("没有为该工作流配置可用的计算槽位")


def resolve_shot_target(shot, profile, cfg):
    return resolve_target_chain(shot, profile, cfg)[0]


def list_compute_targets(cfg: dict[str, Any], *, probe: bool = False,
                         active_lanes: Collection[str] | None = None) -> dict[str, Any]:
    edition = cfg.get("STUDIO_EDITION", "friend")
    local_on = local_gpu_enabled(cfg)
    hardware = local_hardware.get_local_hardware(refresh=probe)
    tela = local_hardware.get_local_tela_status(cfg, refresh=probe)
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
                row["available"] = ready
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
        if probe and not local:
            live_url = url
            if not live_url and row.get("instanceStatus") == "running":
                state = AUTODL_MANAGER._pool(cfg).get(slot)
                live_url = state.url if state else ""
            status, health = _comfy_get_json(live_url, "/tela/health", cfg, timeout=2) if live_url else (0, {})
            if status != 200 or not isinstance(health, dict) or not health.get("ok"):
                health = {}
            row.update(telaAvailable=bool(health.get("available") or health.get("tela_bin_ready")),
                       telaReady=bool(health.get("tela_ready") or health.get("tela_bin_ready")),
                       telaBusy=bool(health.get("busy")))
        if "reachable" not in row and row.get("comfyReady") is not None:
            row["reachable"] = bool(row["comfyReady"])
            row["online"] = bool(row["comfyReady"])
        row["busy"] |= bool(row.get("queueBusy"))
        targets.append(row)
    if local_on:
        url = local_url(cfg, "local:tela")
        stamp, status, data = _TELA_CACHE.get(url, (-float("inf"), 0, {}))
        if url and (probe or now - stamp >= _LOCAL_PROBE_TTL):
            status, data = _comfy_get_json(url, "/health", {}, timeout=1)
            data = data if isinstance(data, dict) else {}
            _TELA_CACHE[url] = now, status, data
        binary = tela["binaryReady"]
        reason = local_hardware.tela_disabled_reason(hardware, tela, {})
        reachable = 200 <= status < 300
        ready = reachable and bool(data.get("ready"))
        targets.append(dict(id="local:tela", label=_TARGET_LABELS["local:tela"], kind="local",
                            mediaScope="all", configured=bool(binary or url), available=not reason,
                            supported=hardware["localRunnable"], offloadLevel=hardware["offloadLevel"],
                            modelsReady=tela["modelsReady"], missingModels=tela["missingModels"], disabledReason=reason,
                            busy="local:tela" in (active_lanes or ()), binaryReady=binary, telaReady=ready,
                            reachable=reachable, online=ready, gpu=data.get("gpu", hardware["gpuName"]),
                            vramFreeMb=data.get("vram_free_mb", hardware["vramFreeMb"]),
                            vramTotalMb=data.get("vram_total_mb", hardware["vramTotalMb"])))
    return dict(
        edition=edition,
        features={"localGpu": local_on, "cloudConfigured": bool(cloud_slots(cfg))},
        localHardware=hardware,
        localTela=tela,
        concurrencyMode=cloud["concurrencyMode"],
        preferredSlot=cloud["preferredSlot"],
        targets=targets,
    )
