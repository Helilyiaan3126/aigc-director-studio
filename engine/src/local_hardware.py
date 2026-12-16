"""Local GPU, host RAM and Tela readiness shared by the engine and Studio CLI."""
from __future__ import annotations

import argparse
import csv
import ctypes
import json
import os
import platform
import shutil
import subprocess
import sys
import time
from collections.abc import Mapping
from functools import lru_cache
from pathlib import Path
from typing import Any, TypedDict

from engine_settings import configure_console, load_engine_config, local_gpu_enabled

BASE_MODELS = (
    "text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
    "vae/minimax_h3_video_vae_fp16.safetensors",
    "vae/minimax_h3_audio_vae_fp32.safetensors",
)
REF2VA_MODELS = (
    "diffusion_models/minimax-h3-ref2va-int4.safetensors",
    "loras/pika_h3_flex_ref2va_v1_bf16.safetensors",
)
FL2VA_MODELS = (
    "diffusion_models/minimax-h3-fl2va-int4.safetensors",
    "loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors",
)
REQUIRED_MODELS = BASE_MODELS + REF2VA_MODELS + FL2VA_MODELS
HYBRID_MODELS = (
    "diffusion_models/minimax-h3-hybrid-fl2va-ref2va-b25-49-int4-local.safetensors",
    "diffusion_models/minimax_h3_hybrid_fl2va_ref2va_b25-49-int8-local.safetensors",
)
RESOLUTIONS = ("480p", "768p", "1080p")
_CACHE_SECONDS = 10


class HardwareProbe(TypedDict):
    probed: bool
    platform: str
    gpuVendor: str
    gpuName: str
    computeCap: float | None
    vramTotalMb: int
    vramFreeMb: int
    ramTotalGb: float
    ramAvailGb: float | None


class LocalHardwareReport(HardwareProbe):
    tier: str
    localRunnable: bool
    maxResolution: str
    supportedResolutions: list[str]
    offloadLevel: str
    recommendedVramBudget: str
    summary: str
    reason: str


class LocalTelaStatus(TypedDict):
    enabled: bool
    binaryReady: bool
    binaryPath: str
    doctorOk: bool | None
    modelsDir: str
    modelsReady: bool
    missingModels: list[str]
    presentModels: list[str]
    missingHybrid: list[str]


def evaluate_local_hardware(probe: Mapping[str, Any]) -> LocalHardwareReport:
    vendor = str(probe.get("gpuVendor") or "unknown").lower()
    name = str(probe.get("gpuName") or "未检测到显卡")
    system = str(probe.get("platform") or "")
    cap = float(probe["computeCap"]) if probe.get("computeCap") is not None else None
    vram = int(probe.get("vramTotalMb") or 0)
    ram = float(probe.get("ramTotalGb") or 0)
    reason = ""
    if vendor != "nvidia" or (cap is not None and cap < 8.6) or vram < 9800 or ram < 22:
        tier, count, offload, budget = "unsupported", 0, "unsupported", "auto"
        compute = f"，算力 {cap:g}" if cap is not None else ""
        reason = (f"检测到 {name}（{vendor}{compute}），显存 {vram / 1024:.1f} GB（{vram} MB），内存 {ram:g} GB。"
                  "本机运行至少需要 NVIDIA RTX 30xx 或更新显卡（sm_86+）、10 GB 显存和 24 GB 内存。")
    elif vram < 11500 or (vram < 13500 and ram < 29):
        tier, count, offload, budget = "tier_480p_offload", 1, "moderate", "8gb"
    elif vram < 13500 or ram < 29:
        tier, count, offload, budget = "tier_768p_offload", 2, "moderate", "8gb"
    elif vram < 22000:
        tier, count, offload, budget = "tier_16gb_sweetspot", 3, "light", "auto"
    else:
        tier, count, offload, budget = "tier_24gb_full", 3, "none", "auto"
    max_res = RESOLUTIONS[count - 1] if count else "none"
    ram_text = f"{ram:.1f}".rstrip("0").rstrip(".")
    summary = f"{name} · 显存 {vram} MiB ({vram / 1024:.1f} GB) · 内存 {ram_text} GB · {max_res if count else '配置不足'}"
    return LocalHardwareReport(
        probed=bool(probe.get("probed", True)),
        platform=system, gpuVendor=vendor, gpuName=name, computeCap=cap,
        vramTotalMb=vram, vramFreeMb=int(probe.get("vramFreeMb") or 0),
        ramTotalGb=ram, ramAvailGb=probe.get("ramAvailGb"),
        tier=tier, localRunnable=count > 0, maxResolution=max_res,
        supportedResolutions=list(RESOLUTIONS[:count]), offloadLevel=offload,
        recommendedVramBudget=budget if system == "win32" and vram < 13500 else "auto",
        summary=summary, reason=reason,
    )


def _output(*args: str) -> str:
    try:
        return subprocess.check_output(args, stderr=subprocess.DEVNULL, encoding="utf-8", errors="replace",
                                       timeout=3, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def total_ram_gb() -> float:
    try:
        if sys.platform == "win32":
            class MemoryStatus(ctypes.Structure):
                _fields_ = [("length", ctypes.c_uint32), ("load", ctypes.c_uint32),
                            ("total", ctypes.c_uint64), ("other", ctypes.c_uint64 * 6)]

            status = MemoryStatus(length=ctypes.sizeof(MemoryStatus))
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
                return status.total / 1024 ** 3
        elif sys.platform == "darwin":
            return int(_output("sysctl", "-n", "hw.memsize")) / 1024 ** 3
        else:
            for line in Path("/proc/meminfo").read_text().splitlines():
                if line.startswith("MemTotal:"):
                    return int(line.split()[1]) / 1024 ** 2
    except (OSError, ValueError, IndexError, AttributeError):
        pass
    return 0.0


def avail_ram_gb() -> float | None:
    try:
        if sys.platform == "win32":
            class MemoryStatus(ctypes.Structure):
                _fields_ = [("length", ctypes.c_uint32), ("load", ctypes.c_uint32),
                            ("total", ctypes.c_uint64), ("avail", ctypes.c_uint64),
                            ("other", ctypes.c_uint64 * 5)]

            status = MemoryStatus(length=ctypes.sizeof(MemoryStatus))
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)) and status.avail:
                return round(status.avail / 1024 ** 3, 2)
        elif sys.platform != "darwin":
            for line in Path("/proc/meminfo").read_text().splitlines():
                if line.startswith("MemAvailable:"):
                    return round(int(line.split()[1]) / 1024 ** 2, 2)
    except (OSError, ValueError, IndexError, AttributeError):
        pass
    return None


def probe_local_hardware() -> HardwareProbe:
    probe = HardwareProbe(probed=True, platform=sys.platform, gpuVendor="unknown", gpuName="", computeCap=None,
                          vramTotalMb=0, vramFreeMb=0, ramTotalGb=round(total_ram_gb(), 2),
                          ramAvailGb=avail_ram_gb())
    if sys.platform == "darwin":
        try:
            data = json.loads(_output("system_profiler", "SPDisplaysDataType", "-json"))
            display = data["SPDisplaysDataType"][0]
            name = display.get("sppci_model") or display.get("_name") or ""
            vendor = (name + " " + display.get("spdisplays_vendor", "")).lower()
            probe["gpuName"] = name
            probe["gpuVendor"] = next((v for v in ("apple", "amd", "intel") if v in vendor), "unknown")
        except (ValueError, TypeError, KeyError, IndexError, AttributeError):
            pass
        if probe["gpuVendor"] == "unknown" and platform.machine() == "arm64":
            probe.update(gpuVendor="apple", gpuName="Apple Silicon")
    else:
        output = _output("nvidia-smi", "--query-gpu=name,memory.total,memory.free,compute_cap",
                         "--format=csv,noheader,nounits")
        try:
            # Match Tela's default device, not the sum of multiple cards.
            name, total, free, cap = next(csv.reader(output.splitlines(), skipinitialspace=True))
            probe.update(gpuVendor="nvidia", gpuName=name, vramTotalMb=int(total))
            probe["vramFreeMb"] = int(free) if free.isdigit() else 0
            probe["computeCap"] = float(cap)
        except (StopIteration, ValueError, csv.Error):
            pass
    return probe


@lru_cache(maxsize=1)
def _hardware(_period: int) -> LocalHardwareReport:
    return evaluate_local_hardware(probe_local_hardware())


def get_local_hardware(*, refresh: bool = False) -> LocalHardwareReport:
    if refresh:
        _hardware.cache_clear()
    return _hardware(int(time.monotonic() // _CACHE_SECONDS))


def has_tela_bin(cfg: Mapping[str, Any]) -> bool:
    binary = cfg.get("TELA_BIN")
    return bool(binary and (Path(binary).is_file() or shutil.which(binary)))


def _missing_models(directory: str) -> list[str]:
    if not directory:
        return list(REQUIRED_MODELS + HYBRID_MODELS)
    root = Path(directory)
    missing = [path for path in REQUIRED_MODELS + HYBRID_MODELS if not (root / path).is_file()]
    if missing and root.is_dir():
        names = {Path(path).name for path in missing}
        for parent, _, files in os.walk(root):
            for name in names.intersection(files):
                if (Path(parent) / name).is_file():
                    names.remove(name)
            if not names:
                break
        missing = [path for path in missing if Path(path).name in names]
    return missing


@lru_cache(maxsize=4)
def _installation(binary: str, directory: str, _period: int) -> tuple[bool | None, list[str]]:
    doctor = None
    if binary:
        try:
            models = ("--models", directory) if directory else ()
            result = json.loads(_output(binary, "doctor", "--json", *models))
            doctor = isinstance(result, dict) and result.get("ok", True) is not False
        except ValueError:
            doctor = False
    return doctor, _missing_models(directory)


def get_local_tela_status(cfg: Mapping[str, Any], *, refresh: bool = False) -> LocalTelaStatus:
    if refresh:
        _installation.cache_clear()
    enabled = local_gpu_enabled(cfg) and bool(cfg.get("LOCAL_TELA_ENABLED"))
    binary = str(cfg["TELA_BIN"]) if enabled and has_tela_bin(cfg) else ""
    directory = str(cfg.get("TELA_MODELS") or "")
    doctor, missing = _installation(binary, directory, int(time.monotonic() // _CACHE_SECONDS))
    missing_hybrid = [path for path in missing if path in HYBRID_MODELS]
    missing = [path for path in missing if path not in HYBRID_MODELS]
    present = [path for path in REQUIRED_MODELS if path not in missing]
    return LocalTelaStatus(enabled=enabled, binaryReady=bool(binary), binaryPath=binary, doctorOk=doctor,
                           modelsDir=directory, modelsReady=not missing, missingModels=missing,
                           presentModels=present, missingHybrid=missing_hybrid)


def tier_for_profile(profile: Mapping[str, Any]) -> str:
    # Manifests carry "id", compiled shots carry "profile" (including square presets).
    name = str(profile.get("id") or profile.get("profile") or "")
    tier = name.rsplit("_", 1)[-1].lower()
    return tier if tier in RESOLUTIONS else "480p"


def hardware_reason(hardware: LocalHardwareReport, profile: Mapping[str, Any]) -> str:
    if not hardware["localRunnable"]:
        return hardware["reason"]
    tier = tier_for_profile(profile)
    if tier not in hardware["supportedResolutions"]:
        return f"本机显卡和内存最高支持 {hardware['maxResolution']}，请降低分辨率或改用云端运行 {tier}。"
    return ""


def profile_missing_models(tela, profile):
    missing = list(tela["missingModels"])
    name = profile.get("id") or profile.get("profile") or ""
    if name.startswith("tela_hybrid_") or name in ("tela_extend_w4a8", "tela_dub_w4a8"):
        model = HYBRID_MODELS[1 if name.startswith("tela_hybrid_int8_") else 0]
        if model in tela.get("missingHybrid", []):
            missing.append(model)
    return missing


def tela_disabled_reason(hardware: LocalHardwareReport, tela: LocalTelaStatus,
                         profile: Mapping[str, Any], *, allow_weak: bool = False) -> str:
    reason = hardware_reason(hardware, profile)
    if reason and not allow_weak:
        return reason
    if not tela["enabled"]:
        return "本机 Tela 未启用，请检查 LOCAL_TELA_ENABLED 和 TELA_BIN。"
    if not tela["binaryReady"]:
        return "本机未找到 Tela，请安装或配置 TELA_BIN。"
    missing = profile_missing_models(tela, profile)
    if missing or not tela["modelsReady"]:
        return "本机 Tela 缺少模型，请检查 TELA_MODELS 中的 " + "、".join(missing)
    return ""


def annotate_profile_availability(profile: Mapping[str, Any], *, hardware: LocalHardwareReport,
                                  tela: LocalTelaStatus, local_enabled: bool, cloud_ready: bool,
                                  comfy_ready: bool = False) -> dict[str, Any]:
    is_tela = profile.get("backend") == "tela"
    supported = local_enabled and not hardware_reason(hardware, profile)
    if not local_enabled:
        reason = "本机 GPU 已关闭。"
    elif is_tela:
        reason = tela_disabled_reason(hardware, tela, profile)
    else:
        reason = hardware_reason(hardware, profile)
        if not reason and not comfy_ready:
            port = 8189 if profile.get("kind") == "image" else 8188
            reason = f"未检测到运行中的本机 ComfyUI ({port})。"
    return dict(profile, localSupported=supported, localReady=not reason,
                localOffloadLevel=hardware["offloadLevel"], localReason=reason,
                localModelsMissing=profile_missing_models(tela, profile) if is_tela else [],
                cloudReady=cloud_ready, runnable=cloud_ready or not reason)


if __name__ == "__main__":
    configure_console()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true", help="输出紧凑 JSON")
    options = parser.parse_args()
    print(json.dumps({"localHardware": get_local_hardware(), "localTela": get_local_tela_status(load_engine_config())},
                     ensure_ascii=False, indent=None if options.json else 2))
