"""MiniMax H3 declarative Shot Spec compiler.

Upper-layer creative projects never touch ComfyUI node graphs. They submit a
small declarative Shot Spec; this compiler validates assets, computes 17k+5
frame counts, enforces baseline rules (e.g. forbidden slow-motion terms with
speed_slider), and injects exact ComfyUI API graphs.
"""
from __future__ import annotations

import copy
import hashlib
import json
import math
import os
import re
import subprocess
import threading
from functools import wraps
from pathlib import Path
from typing import Any

from compute_targets import cloud_slots, tela_available
from engine_settings import ROOT as ENGINE_ROOT, load_engine_config

PROFILES_DIR = ENGINE_ROOT / "profiles"

IMAGE_MODES = ("t2i", "i2i", "image_edit", "styleref")
DEFAULT_MAX_REFS = {"hybrid": 9, "ref2va": 9, "i2va": 1, "i2i": 1, "image_edit": 5, "styleref": 1}
VALID_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}
VALID_VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".webm"}
VALID_REF_IMAGE_SIZES = ("match", "max")
VALID_KI_REF_IMAGE_SIZES = (
    "match", "1.2", "1.3", "1.4", "1.5", "1.6", "1.7", "1.8", "1.9",
    "2.0", "2.1", "2.2", "2.3", "2.4", "2.5", "2.6", "2.7", "2.8",
    "2.9", "3.0", "3.1", "max",
)
FORBIDDEN_SPEED_SLIDER_PHRASES = ("慢动作", "slow motion", "slow-motion", "slowmo")


class CompileError(ValueError):
    """Raised when a Shot Spec violates hard production constraints."""

    def __init__(self, errors: list[str]):
        self.errors = errors
        super().__init__("; ".join(errors))


def _normalize_presets(raw_presets: Any) -> dict[str, tuple[int, int]]:
    out: dict[str, tuple[int, int]] = {}
    if not isinstance(raw_presets, dict):
        return out
    for key, val in raw_presets.items():
        if isinstance(val, (list, tuple)) and len(val) == 2:
            out[str(key)] = (int(val[0]), int(val[1]))
        elif isinstance(val, str):
            norm = val.replace("×", "x").replace("X", "x")
            if "x" in norm:
                parts = norm.split("x", 1)
                out[str(key)] = (int(parts[0].strip()), int(parts[1].strip()))
    return out


_PROFILE_LOCK = threading.RLock()


def profile_lock(fn):
    @wraps(fn)
    def locked(*args, **kwargs):
        with _PROFILE_LOCK:
            return fn(*args, **kwargs)
    return locked


@profile_lock
def load_profiles(profiles_dir: Path | None = None, *, include_disabled: bool | None = None, edition: str | None = None) -> dict[str, dict[str, Any]]:
    """Load validated profile/template pairs from disk."""
    profiles: dict[str, dict[str, Any]] = {}
    target_dir = profiles_dir or PROFILES_DIR
    if not target_dir.is_dir():
        return profiles

    config = load_engine_config()
    edition = edition or config["STUDIO_EDITION"]
    visibility = "pro_enabled" if edition == "pro" else "enabled"
    if include_disabled is None:
        include_disabled = os.environ.get("H3_SHOW_ALL_PROFILES", "").strip() == "1"

    for manifest_path in sorted(target_dir.glob("*.profile.json")):
        try:
            data = json.loads(manifest_path.read_text(encoding="utf-8").lstrip("\ufeff"))
        except Exception:
            continue
        if not isinstance(data, dict):
            continue
        if not include_disabled and data.get(visibility) is False:
            continue
        pid = str(data.get("id") or manifest_path.name.removesuffix(".profile.json")).strip()
        tpl = str(data.get("template") or "").strip()
        tela = data.get("backend") == "tela"
        if (tela and not include_disabled and not default_target(data, edition).startswith("cloud:")
                and not (tela_available(dict(config, STUDIO_EDITION=edition)) or cloud_slots(config))):
            continue
        if not pid or (not tela and not tpl):
            continue
        tpl_path = target_dir / tpl
        if not tela and not tpl_path.is_file():
            continue

        data.update(id=pid, template=tpl or None, backend="tela" if tela else "remote_http", presets=_normalize_presets(data.get("presets")))
        data["default_target"] = default_target(data, edition)
        profiles[pid] = data
    ordered = sorted(
        profiles.items(),
        key=lambda kv: (int(kv[1].get("order", 999)), kv[0]),
    )
    return dict(ordered)


def _derive_slots(mode: str, max_refs: int) -> list[dict[str, Any]]:
    image_labels = {
        "image_edit": ("待编辑主图 (<Picture 1>)", "输入待编辑主图"),
        "i2i": ("待精修 / 转译原图", "输入待质感精修或艺术化重绘的图片"),
        "styleref": ("画风参考底图 (<Picture 1>)", "锁定画风、色调与笔触的参考图"),
    }
    if mode in image_labels:
        label, description = image_labels[mode]
        slots = [{
            "key": "image1", "label": label, "mediaType": "image",
            "required": True, "maxCount": 1, "description": description,
        }]
        for idx in range(2, max_refs + 1):
            slots.append({
                "key": f"image{idx}", "label": f"参考图 {idx} (<Picture {idx}>)",
                "mediaType": "image", "required": False, "maxCount": 1,
                "description": "可选辅助参考图",
            })
        return slots
    if mode == "hybrid":
        return [dict(key=key, label=label, mediaType="image", required=False, maxCount=1)
                for key, label in [("first_frame", "首帧"), ("last_frame", "尾帧"),
                                   *((f"image{i}", f"参考图 {i}") for i in range(1, 10))]]
    if mode == "ref2va":
        count = max(1, max_refs or 9)
        slots: list[dict[str, Any]] = [
            {
                "key": "image1",
                "label": "主参考图/角色图",
                "mediaType": "image",
                "required": True,
                "maxCount": 1,
                "description": "主参考图/角色图（必填）",
            }
        ]
        for idx in range(2, count + 1):
            slots.append({
                "key": f"image{idx}",
                "label": f"参考图 {idx}",
                "mediaType": "image",
                "required": False,
                "maxCount": 1,
                "description": "可选辅助参考图",
            })
        return slots
    if mode == "i2va":
        return [
            {
                "key": "first_frame",
                "label": "首帧锁定图",
                "mediaType": "image",
                "required": True,
                "maxCount": 1,
                "description": "锁定视频首帧画面（必填）",
            }
        ]
    if mode == "upscale":
        return [
            {
                "key": "input_video",
                "label": "待超分输入视频",
                "mediaType": "video",
                "required": True,
                "maxCount": 1,
                "description": "待超分到 2K 的输入视频文件（必填）",
            }
        ]
    return []


def _derive_params(
    profile: dict[str, Any],
    kind: str,
    mode: str,
    presets: dict[str, tuple[int, int]],
    default_duration_sec: int | float | None,
    default_upscale_2k: bool,
) -> list[dict[str, Any]]:
    aspect_options = list(presets.keys()) or ["16:9"]
    default_aspect = _default_aspect(profile, kind)
    params: list[dict[str, Any]] = [
        {
            "key": "aspect",
            "label": "画幅比例",
            "type": "select",
            "options": aspect_options,
            "default": default_aspect,
        }
    ]
    if mode == "i2i" and aspect_options == ["follow_ref"]:
        params.clear()
    if kind == "video":
        params.append({
            "key": "duration_sec",
            "label": "时长（秒）",
            "type": "number",
            "min": 2,
            "max": 15,
            "step": 1,
            "default": default_duration_sec if default_duration_sec is not None else 8,
        })
    params.append({
        "key": "seed",
        "label": "随机种子",
        "type": "number",
        "min": 0,
        "max": 2147483647,
        "step": 1,
        "default": 2026112201,
    })
    if mode in ("ref2va", "hybrid"):
        params.append({
            "key": "ref_image_size",
            "label": "参考图尺寸（max 会大幅增加耗时）",
            "type": "select",
            "options": ["match", "0.92mp", "1.5mp", "max"] if profile.get("backend") == "tela" else ["match", "max"],
            "default": "match",
        })
    if profile.get("backend") != "tela" and (default_upscale_2k or "default_upscale_2k" in profile):
        params.append({
            "key": "upscale_2k",
            "label": "顺手 2K 超分",
            "type": "boolean",
            "default": default_upscale_2k,
        })
    params.append({
        "key": "steps",
        "label": "采样步数",
        "type": "number",
        "default": int(profile.get("steps", 8)),
        "locked": True,
    })
    params.append({
        "key": "sampler",
        "label": "采样器",
        "type": "text",
        "default": str(profile.get("sampler", "euler")),
        "locked": True,
    })
    return params


def _derive_hints(kind: str, fps: int, uses_speed_slider: bool) -> dict[str, Any]:
    forbidden = list(FORBIDDEN_SPEED_SLIDER_PHRASES) if kind == "video" and uses_speed_slider else []
    if kind == "video":
        return {
            "forbiddenPhrases": forbidden,
            "frameGrid": "17k+5",
            "fps": fps,
            "minFrames": 39,
            "maxFrames": 362,
            "promptLanguage": "zh",
        }
    return {
        "forbiddenPhrases": forbidden,
        "frameGrid": None,
        "fps": fps,
        "promptLanguage": "en" if kind == "image" else "any",
    }


def default_target(profile, edition=None):
    if profile.get("default_target"):
        return profile["default_target"]
    if profile.get("backend") == "tela":
        cfg = load_engine_config()
        if edition:
            cfg = dict(cfg, STUDIO_EDITION=edition)
        return "cloud:auto" if not tela_available(cfg) and cloud_slots(cfg) else "local:tela"
    if profile["id"].startswith("local_") and _profile_kind(profile) == "video":
        if (edition or load_engine_config()["STUDIO_EDITION"]) == "pro":
            return "local:video"
    return "cloud:auto"


def build_profile_schema(profile: dict[str, Any]) -> dict[str, Any]:
    """Build complete declarative profile schema, deriving missing fields automatically."""
    mode = str(profile.get("mode") or "ref2va")
    kind = _profile_kind(profile)
    fps = int(profile.get("fps", 24))
    uses_speed_slider = bool(profile.get("uses_speed_slider", False))
    default_max_refs = DEFAULT_MAX_REFS.get(mode, 0)
    max_refs = int(profile["max_refs"]) if profile.get("max_refs") is not None else default_max_refs
    default_duration_sec = (
        profile["default_duration_sec"]
        if "default_duration_sec" in profile
        else (None if kind != "video" else 8)
    )
    default_upscale_2k = bool(profile.get("default_upscale_2k", False))
    presets_norm = _normalize_presets(profile.get("presets"))

    slots = (
        copy.deepcopy(profile["slots"])
        if profile.get("slots") is not None
        else _derive_slots(mode, max_refs)
    )
    params = (
        copy.deepcopy(profile["params"])
        if profile.get("params") is not None
        else _derive_params(profile, kind, mode, presets_norm, default_duration_sec, default_upscale_2k)
    )
    hints = (
        copy.deepcopy(profile["hints"])
        if profile.get("hints") is not None
        else _derive_hints(kind, fps, uses_speed_slider)
    )

    return {
        "id": profile["id"],
        "label": profile["label"],
        "backend": "tela" if profile.get("backend") == "tela" else "local" if default_target(profile).startswith("local:") else "remote_http",
        "default_target": default_target(profile),
        **{key: profile[key] for key in ("target_chain", "vram_tier", "tolerations", "local_tiled_vae") if key in profile},
        "enabled": profile.get("enabled") is True if profile.get("backend") == "tela" else bool(profile.get("enabled", True)),
        "pro_enabled": bool(profile.get("pro_enabled", True)),
        "order": int(profile.get("order", 999)),
        "version": str(profile.get("version") or "1.0"),
        "tags": list(profile.get("tags") or []),
        "notes": str(profile.get("notes") or ""),
        "mode": mode,
        "kind": kind,
        "steps": int(profile.get("steps", 8)),
        "sampler": str(profile.get("sampler", "euler")),
        "fps": fps,
        "uses_speed_slider": uses_speed_slider,
        "max_refs": max_refs,
        "supports_keyframe_guides": mode == "hybrid" or bool(profile.get("supports_keyframe_guides", False)),
        "default_duration_sec": default_duration_sec,
        "default_upscale_2k": default_upscale_2k,
        "presets": {k: f"{v[0]}x{v[1]}" for k, v in presets_norm.items()},
        "summary": str(profile.get("summary") or ""),
        "slots": slots,
        "params": params,
        "hints": hints,
    }


def list_profiles(profiles_dir: Path | None = None, *, include_disabled: bool | None = None) -> list[dict[str, Any]]:
    return [build_profile_schema(p) for p in load_profiles(profiles_dir, include_disabled=include_disabled).values()]


def snap_frames(duration_sec: float | None = None, frames: int | None = None, fps: int = 24) -> tuple[int, float]:
    """Snap target duration/frames to the MiniMax H3 17*k+5 frame grid."""
    if frames is not None:
        raw = int(frames)
    elif duration_sec is not None:
        raw = int(round(float(duration_sec) * fps))
    else:
        raw = 192
    # Allowed k values: 2..21 -> 39..362 frames
    k = max(2, min(21, int(round((raw - 5) / 17.0))))
    snapped = 17 * k + 5
    return snapped, round(snapped / float(fps), 2)


def _profile_kind(profile: dict[str, Any]) -> str:
    mode = profile.get("mode")
    default = "image" if mode in (*IMAGE_MODES, "image") else "video"
    return str(profile.get("kind") or ("upscale" if mode == "upscale" else default))


def _default_aspect(profile: dict[str, Any], kind: str) -> str:
    presets = _normalize_presets(profile.get("presets"))
    if kind == "image":
        for param in profile.get("params") or []:
            if param["key"] == "aspect" and param.get("default") in presets:
                return param["default"]
        return next(iter(presets), "16:9")
    return "16:9" if "16:9" in presets else next(iter(presets), "16:9")


def resolve_dimensions(
    profile: dict[str, Any],
    aspect: str | None = None,
    width: int | None = None,
    height: int | None = None,
) -> tuple[int, int]:
    kind = _profile_kind(profile)
    if (width is None) != (height is None) and kind == "image":
        raise CompileError(["自定义分辨率需要同时提供 width 和 height"])
    if width is not None and height is not None:
        try:
            w, h = int(width), int(height)
        except (TypeError, ValueError, OverflowError) as exc:
            raise CompileError(["自定义分辨率必须使用整数"]) from exc
        grid = 16 if kind == "image" else 32
        if any(isinstance(v, float) and not v.is_integer() for v in (width, height)):
            raise CompileError(["自定义分辨率必须使用整数"])
        if w % grid != 0 or h % grid != 0:
            raise CompileError([f"自定义分辨率必须是 {grid} 的倍数，当前为 {w}x{h}"])
        if w < 256 or h < 256 or w > 4096 or h > 4096:
            raise CompileError([f"自定义分辨率越界: {w}x{h}"])
        return w, h
    presets = _normalize_presets(profile.get("presets"))
    key = (aspect or (_default_aspect(profile, kind) if kind == "image" else "16:9")).strip()
    if key not in presets:
        raise CompileError([f"profile '{profile['id']}' 不支持画幅 '{key}'，可选: {list(presets.keys())}"])
    if profile.get("backend") == "tela" and any(n % 32 for n in presets[key]):
        raise CompileError(["Tela 分辨率必须是 32 的倍数"])
    return presets[key]


def _sha256_short(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()[:12]


def _normalize_refs(refs: Any) -> list[tuple[str, str]]:
    """Normalize refs dict/list into ordered [(slot_name, path_str), ...]."""
    if not refs:
        return []
    if isinstance(refs, list):
        return [(f"image{i + 1}", str(p)) for i, p in enumerate(refs) if p]
    if isinstance(refs, dict):
        ordered_keys = ["first_frame", "last_frame", *(f"image{i}" for i in range(1, 10)), *(f"video{i}" for i in range(1, 4))]
        items: list[tuple[str, str]] = []
        seen = set()
        for k in ordered_keys:
            if k in refs and refs[k]:
                items.append((k, str(refs[k])))
                seen.add(k)
        for k, v in refs.items():
            if k not in seen and v:
                items.append((k, str(v)))
        return items
    return []


def _sanitize_token(s: str) -> str:
    return re.sub(r"[^A-Za-z0-9_\-]", "_", s.strip()) or "shot"


def _inject_t2v_inputs(graph: dict[str, Any], prompt_exec: str, width: int, height: int, frames: int) -> None:
    if "20" in graph and isinstance(graph["20"], dict) and isinstance(graph["20"].get("inputs"), dict):
        node20_inputs = graph["20"]["inputs"]
        node20_inputs["prompt"] = prompt_exec
        node20_inputs["width"] = width
        node20_inputs["height"] = height
        node20_inputs["length"] = frames
        return
    for node in graph.values():
        if not isinstance(node, dict) or not isinstance(node.get("inputs"), dict):
            continue
        inputs = node["inputs"]
        if "prompt" in inputs:
            inputs["prompt"] = prompt_exec
        elif inputs.get("text") == "__PROMPT__":
            inputs["text"] = prompt_exec
        if "width" in inputs and "height" in inputs:
            inputs["width"] = width
            inputs["height"] = height
            if "length" in inputs:
                inputs["length"] = frames


def _inject_seed(graph: dict[str, Any], seed: int) -> None:
    if "24" in graph and graph["24"].get("class_type") == "RandomNoise":
        graph["24"]["inputs"]["noise_seed"] = seed
        return
    if "26" in graph and graph["26"].get("class_type") == "KiSelfLiftH3Sampler":
        graph["26"]["inputs"]["seed"] = seed
        return
    for node in graph.values():
        if not isinstance(node, dict) or not isinstance(node.get("inputs"), dict):
            continue
        ct = node.get("class_type")
        if ct == "RandomNoise" and "noise_seed" in node["inputs"]:
            node["inputs"]["noise_seed"] = seed
        elif ct in ("KSampler", "KSamplerAdvanced", "KiSelfLiftH3Sampler") and "seed" in node["inputs"]:
            node["inputs"]["seed"] = seed


def _image_number(
    spec: dict[str, Any], key: str, default: float, minimum: float, maximum: float,
    errors: list[str],
) -> float:
    value = spec.get(key, default)
    if type(value) in (int, float) and minimum <= value <= maximum:
        return float(value)
    errors.append(f"{key} 必须在 {minimum} 到 {maximum} 之间")
    return default


def _profile_choice(
    spec: dict[str, Any], param: dict[str, Any], fallback: str, errors: list[str],
) -> str:
    key = param["key"]
    value = spec.get(key, param.get("default", fallback))
    options = param.get("options", param.get("enum"))
    if options is not None and value not in options:
        errors.append(f"{key} 不支持 {value!r}，可选: {options}")
        return fallback
    return value


def _apply_unet_model(
    graph: dict[str, Any], spec: dict[str, Any], param: dict[str, Any], errors: list[str],
) -> None:
    for node in graph.values():
        if node["class_type"] == "UNETLoader":
            inputs = node["inputs"]
            inputs["unet_name"] = _profile_choice(spec, param, inputs["unet_name"], errors)
            return
    errors.append("profile 声明了 unet_model，但模板缺少 UNETLoader")


def _apply_model_lora(
    graph: dict[str, Any], node_id: str, spec: dict[str, Any],
    strength_key: str, errors: list[str], name: str | None,
) -> None:
    inputs = graph[node_id]["inputs"]
    if name not in (None, "", "none"):
        strength = _image_number(spec, strength_key, inputs["strength_model"], 0, 1.2, errors)
        if strength != 0:
            inputs.update(lora_name=name, strength_model=strength)
            return

    upstream = graph.pop(node_id)["inputs"]["model"]
    for node in graph.values():
        for key, value in node["inputs"].items():
            if value == [node_id, 0]:
                node["inputs"][key] = upstream.copy()


def _apply_video_tuning_overrides(
    graph: dict[str, Any],
    spec: dict[str, Any],
    profile: dict[str, Any],
    steps: int,
    errors: list[str],
) -> None:
    """Apply optional lightweight U32/video tuning overrides without duplicating .api.json files."""
    if spec.get("motion_repair_strength") is not None:
        repair_id = next(
            (
                nid for nid, node in graph.items()
                if isinstance(node, dict)
                and node.get("class_type") == "LoraLoaderModelOnly"
                and (node.get("inputs") or {}).get("lora_name") == "Motion_Repair_V2.safetensors"
            ),
            None,
        )
        if repair_id is None:
            errors.append("当前工作流不含 Motion_Repair_V2 LoRA 节点，不支持 motion_repair_strength")
        else:
            _apply_model_lora(
                graph,
                repair_id,
                spec,
                "motion_repair_strength",
                errors,
                graph[repair_id]["inputs"]["lora_name"],
            )

    selflift_nodes = [
        node for node in graph.values()
        if isinstance(node, dict) and node.get("class_type") == "KiSelfLiftH3Sampler"
    ]
    if spec.get("lowres_scale") is not None:
        if not selflift_nodes:
            errors.append("当前工作流不含 KiSelfLiftH3Sampler，不支持 lowres_scale")
        else:
            val = spec["lowres_scale"]
            if type(val) in (int, float) and 0.25 <= float(val) <= 1.0:
                for node in selflift_nodes:
                    node["inputs"]["lowres_scale"] = float(val)
            else:
                errors.append("lowres_scale 必须在 0.25 到 1.0 之间")

    if spec.get("transition_step") is not None:
        if not selflift_nodes:
            errors.append("当前工作流不含 KiSelfLiftH3Sampler，不支持 transition_step")
        else:
            val = spec["transition_step"]
            if type(val) is int and 1 <= val <= steps:
                for node in selflift_nodes:
                    node["inputs"]["transition_step"] = val
            else:
                errors.append(f"transition_step 必须是 1 到 {steps} 之间的整数")

    if spec.get("unet_model") is not None:
        raw_unet = spec["unet_model"]
        unet_param = next((pm for pm in (profile.get("params") or []) if pm.get("key") == "unet_model"), None)
        unet_node = next(
            (n for n in graph.values() if isinstance(n, dict) and n.get("class_type") == "UNETLoader"),
            None,
        )
        if unet_node is None:
            errors.append("当前工作流缺少 UNETLoader，不支持 unet_model")
        elif unet_param is not None:
            unet_node["inputs"]["unet_name"] = _profile_choice(
                spec, unet_param, unet_node["inputs"]["unet_name"], errors
            )
        elif not isinstance(raw_unet, str) or not raw_unet.strip():
            errors.append("unet_model 必须为非空模型文件名")
        else:
            clean_unet = raw_unet.strip()
            if "/" in clean_unet or "\\" in clean_unet or ".." in clean_unet or not clean_unet.endswith(".safetensors"):
                errors.append("unet_model 必须为单个 .safetensors 文件名")
            else:
                unet_node["inputs"]["unet_name"] = clean_unet


def _stage_image_input(
    raw_path: str,
    slot_prefix: str,
    slot_name: str,
    node_id: str,
    stage_tag: str,
    project_id: str,
    shot_id: str,
    graph: dict[str, Any],
    input_files: list[dict[str, Any]],
    errors: list[str],
    *,
    error_label: str = "参考图",
) -> bool:
    p = Path(raw_path)
    if not p.is_file():
        errors.append(f"{error_label} {slot_name} 不存在: {raw_path}")
        return False
    if p.suffix.lower() not in VALID_IMAGE_EXTS:
        errors.append(f"{error_label} {slot_name} 格式不支持 ({p.suffix}): {raw_path}")
        return False
    file_hash = _sha256_short(p)
    stage_name = f"h3_stage/{_sanitize_token(project_id)}_{_sanitize_token(shot_id)}_{stage_tag}_{file_hash}{p.suffix.lower()}"
    if node_id not in graph:
        graph[node_id] = {"class_type": "LoadImage", "inputs": {"image": stage_name}}
    else:
        graph[node_id]["inputs"]["image"] = stage_name
    input_files.append({
        "slot": f"{slot_prefix} ({slot_name})",
        "node_id": node_id,
        "source_path": str(p.resolve()),
        "stage_name": stage_name,
        "sha256": file_hash,
        "size_bytes": p.stat().st_size,
    })
    return True


def _apply_ref2va_keyframe_guides(
    graph: dict[str, Any],
    guide_first: str | None,
    guide_last: str | None,
    guides: list[dict[str, Any]],
    project_id: str,
    shot_id: str,
    input_files: list[dict[str, Any]],
    errors: list[str],
) -> None:
    """Chain first, last and ordered user guides after ref2va node 20."""
    for stale_id in ("20b", "20c", "49", "50"):
        graph.pop(stale_id, None)
    pos_ref: list[Any] = ["20", 0]
    vae_ref = list(graph["20"]["inputs"].get("vae") or ["18", 0])
    downstream = list(graph.values())
    guide_specs = [
        ("首帧", "first_frame", guide_first, "49", "20b", "ff", 0),
        ("尾帧", "last_frame", guide_last, "50", "20c", "lf", -1),
    ]
    if not isinstance(guides, list):
        errors.append("guides 必须为列表")
        return
    for i, guide in enumerate(guides):
        if (not isinstance(guide, dict) or not isinstance(guide.get("image"), str)
                or not guide["image"].strip() or type(guide.get("frame_idx")) is not int):
            errors.append(f"guides[{i}] 必须包含图片路径 image 和整数 frame_idx")
            continue
        suffix = chr(ord("d") + i) if i < 23 else f"g{i}"
        guide_specs.append((f"引导帧 {i + 1}", f"guides[{i}]", guide["image"],
                            str(51 + i), f"20{suffix}", f"g{i}", guide["frame_idx"]))
    for label, slot_key, raw_p, load_nid, guide_nid, tag, frame_idx in guide_specs:
        if not raw_p:
            continue
        if not _stage_image_input(
            raw_p, label, slot_key, load_nid, tag, project_id, shot_id, graph, input_files, errors,
            error_label=f"{label}图",
        ):
            continue
        graph[guide_nid] = {
            "class_type": "MiniMaxH3AddGuide",
            "inputs": {
                "positive": list(pos_ref),
                "vae": list(vae_ref),
                "latent": ["20", 1],
                "image": [load_nid, 0],
                "frame_idx": frame_idx,
            },
            "_meta": {"title": f"可选{label}像素锚定 (frame_idx={frame_idx})"},
        }
        pos_ref = [guide_nid, 0]

    if pos_ref != ["20", 0]:
        for node in downstream:
            if not isinstance(node, dict):
                continue
            # Preserve the original negative branch for first/last-only workflows.
            if not guides and node.get("class_type") == "ConditioningZeroOut":
                continue
            inputs = node.get("inputs")
            if not isinstance(inputs, dict):
                continue
            for field in ("positive", "conditioning"):
                if inputs.get(field) == ["20", 0]:
                    inputs[field] = list(pos_ref)


def _append_upscale(graph, template_path, width, height, prefix):
    """Attach RelayVSR to the generated video so both outputs share one submission."""
    relay = json.loads(template_path.read_text(encoding="utf-8"))
    source = next(node["inputs"]["video"] for node in graph.values() if node["class_type"] == "SaveVideo")
    relay.pop("1")  # LoadVideo is replaced by the original graph's video output.
    for node_id, node in relay.items():
        for field, value in node["inputs"].items():
            if isinstance(value, list):
                node["inputs"][field] = source if value[0] == "1" else ["relay_" + value[0], value[1]]
        graph["relay_" + node_id] = node
    relay["12"]["inputs"].update(width=width, height=height)
    relay["14"]["inputs"]["filename_prefix"] = prefix + "_2k"


def default_video_profile_id(profiles: dict[str, dict[str, Any]], cfg: dict[str, Any] | None = None) -> str:
    cfg = load_engine_config() if cfg is None else cfg
    preferred = "tela_hybrid_w4a8_480p"
    visibility = "pro_enabled" if cfg.get("STUDIO_EDITION") == "pro" else "enabled"
    if preferred in profiles and profiles[preferred].get(visibility) is not False:
        return preferred
    return next((pid for pid, p in profiles.items() if _profile_kind(p) == "video"
                 and p.get(visibility) is not False), preferred)


def _check_reference_frames(path, warnings):
    try:
        count = int(subprocess.check_output(
            ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=nb_frames",
             "-of", "default=nw=1:nk=1", str(path)], stderr=subprocess.DEVNULL, timeout=5))
    except (OSError, ValueError, subprocess.SubprocessError):
        warnings.append(f"未能核实 {path.name} 帧数，请确认符合 17k+5（环视建议 22 或 39 帧）")
        return
    if count < 5 or (count - 5) % 17:
        warnings.append(f"{path.name} 共 {count} 帧，不符合 17k+5，Tela 可能截尾。环视建议 22 或 39 帧")


def _compile_tela(profile, spec, refs, files, errors, warnings):
    from tela_runner import NATIVE_SAMPLING, normalize_pins, validate_tela_models, video_quant, video_shift
    cfg = load_engine_config()
    defaults = dict(sampler="euler", steps=8, cfg=1.0, shift="6/3", knots=None, spark="on",
                    guidance=None, slg=None, ref_vlm_drop=None, qkv_chunk=None, ram_budget=None,
                    window_frames=None, window_overlap=None, window_blend=None, window_rope=None,
                    spark_topk=None, spark_warmup=None, step_cache="off", step_cache_thresh=None,
                    ref_cache="off", ref_tokens="full", audio="generate", vram_budget=cfg["TELA_VRAM_BUDGET"],
                    preload_codecs=cfg.get("TELA_PRELOAD_CODECS", "auto"),
                    crf=cfg["TELA_CRF"], pix_fmt=cfg["TELA_PIX_FMT"], prompt_neg="", metadata="sidecar", loras=[])
    defaults.update(profile["tela"])
    result = {k: spec.get(k, v) for k, v in defaults.items()}
    native = spec.get("no_lora") is True or spec.get("loras") == []
    if native:
        result.update({key: spec.get(key, value) for key, value in NATIVE_SAMPLING.items()}, loras=[])
    if "knots" in spec:
        knots = spec["knots"]
        result["knots"] = (knots.strip() if isinstance(knots, str) else knots) or None
    elif "steps" in spec:
        result["knots"] = None
    if result["ref_vlm_drop"] not in (None, "on", "off"):
        errors.append("Tela ref_vlm_drop 仅支持 on、off")
    if result["metadata"] not in ("embed", "sidecar", "none"):
        errors.append("Tela metadata 仅支持 embed、sidecar、none")
    hybrid = profile["mode"] == "hybrid" or profile.get("supports_keyframe_guides")
    if hybrid or profile["mode"] == "ref2va":
        try:
            pins, corrected = normalize_pins(spec.get("pins"))
        except ValueError as exc:
            errors.append(str(exc))
            pins = ""
        if pins:
            if corrected:
                warnings.append(f"已按 R16 去掉 pins 帧号的 f 前缀，使用 {pins}")
            result.update(NATIVE_SAMPLING, pins=pins, loras=[])
            warnings.append("已按 R15 禁用 Pika 6 步，使用无 LoRA 原生 20 步，避免 pins 导致立体声失相干")
        if spec.get("keyframe_until") not in (None, ""):
            try:
                result["keyframe_until"] = float(spec["keyframe_until"])
                if not 0 <= result["keyframe_until"] <= 1:
                    raise ValueError
            except (TypeError, ValueError):
                errors.append("keyframe_until 必须在 0 到 1 之间")
    for key in ("quant", "loras"):
        if not isinstance(result[key], list) or not all(isinstance(v, str) for v in result[key]):
            errors.append(f"Tela {key} 必须为字符串列表")
            result[key] = []
    if profile["mode"] != "upscale":
        try:
            validate_tela_models(result.get("checkpoint"), result["loras"])
            result["shift"] = video_shift(result["shift"], result["loras"])
        except ValueError as exc:
            errors.append(str(exc))
        result["quant"] = video_quant(result["quant"])
        if result["cfg"] != 1.0:
            warnings.append("已按 R03 将 Tela CFG 锁定为 1.0")
        result["cfg"] = 1.0
    bindings = dict(refs)
    if hybrid:
        for i in range(1, 10):
            key = f"image{i}"
            if spec.get(key):
                bindings[key] = str(spec[key])
        for i in range(1, 4):
            key = f"video{i}"
            if spec.get(key):
                bindings[key] = str(spec[key])
        bindings = dict(_normalize_refs(bindings))
    result.update(refs=[], first_frame=None, last_frame=None)
    for slot in ("first_frame", "last_frame"):
        if spec.get(slot):
            bindings[slot] = str(spec[slot])
    default_size = next((p["default"] for p in profile.get("params", [])
                         if p["key"] == "ref_image_size"), "match")
    global_size = next(
        (v for v in (spec.get("ref_size"), spec.get("ref_image_size"), default_size)
         if v is not None and str(v).strip() != ""),
        "match",
    )
    uses_max = False
    image_count = 0
    for slot, raw in bindings.items():
        if not hybrid and profile["mode"] == "i2va":
            slot = {"image1": "first_frame", "image2": "last_frame"}.get(slot, slot)
        anchor = slot in ("first_frame", "last_frame")
        is_video = bool(re.fullmatch(r"video[1-3]", slot))
        allowed = (anchor and profile["mode"] == "i2va") or (not anchor and profile["mode"] == "ref2va")
        if hybrid:
            allowed = anchor or re.fullmatch(r"image[1-9]", slot) or is_video
        if not allowed:
            errors.append(f"Tela {profile['mode']} 不支持槽位 {slot}")
            continue
        match = re.search(r":([^:\\/]*)$", raw) if (not anchor and not is_video) else None
        path = Path(raw[:match.start()] if match else raw)
        valid_exts = VALID_VIDEO_EXTS if is_video else VALID_IMAGE_EXTS
        if not path.is_file() or path.suffix.lower() not in valid_exts:
            errors.append(f"参考{'视频' if is_video else '图'}不存在或格式不支持: {path}")
            continue
        source = str(path.resolve())
        files.append(dict(slot=slot, source_path=source, sha256=_sha256_short(path), size_bytes=path.stat().st_size))
        if anchor:
            result[slot] = source
        elif is_video:
            _check_reference_frames(path, warnings)
            result["refs"].append(source)
        else:
            image_count += 1
            raw_size = match.group(1) if match else global_size
            size = "" if raw_size is None else str(raw_size).strip()
            if size == "max":
                uses_max = True
            elif size not in ("", "match"):
                mp = re.fullmatch(r"([0-9]+(?:[.][0-9]+)?)(?:mp)?", size)
                dims = re.fullmatch(r"([0-9]+)x([0-9]+)", size)
                if mp and float(mp[1]) > 0:
                    size = mp[1] + "mp"
                elif not dims or any(int(n) <= 0 or int(n) % 32 for n in dims.groups()):
                    errors.append(f"Tela 参考图尺寸 '{size}' 无效，请使用 match、max、正数 MP 或宽高均为 32 倍数的 WxH")
            result["refs"].append(source + (f":{size}" if size and size != "match" else ""))
    if result.get("pins") and len(result["pins"].split(",")) != image_count:
        errors.append(f"pins 需要 {image_count} 项，每张参考图一项，不计视频和首尾帧。未定位的图片请填 none")
    if uses_max and image_count > 3:
        warnings.append("超过 3 张参考图且使用 max 会增加显存占用和编码耗时，建议使用 match")
    if not hybrid and profile["mode"] == "i2va" and not result["first_frame"]:
        errors.append("Tela 首帧必须提供")
    if hybrid and not (result["first_frame"] or result["refs"]):
        errors.append("Tela Hybrid 至少提供首帧或 1 张参考图")
    if not hybrid and profile["mode"] == "ref2va" and not 1 <= len(result["refs"]) <= 9:
        errors.append("Tela Ref2VA 需要 1–9 张参考图")
    return result


@profile_lock
def compile_shot(spec: dict[str, Any], profiles_dir: Path | None = None) -> dict[str, Any]:
    """Validate and compile a single shot for its profile backend."""
    errors: list[str] = []
    warnings: list[str] = []

    target_dir = profiles_dir or PROFILES_DIR
    profiles = load_profiles(target_dir, include_disabled=True)

    project_id = str(spec.get("project_id") or "").strip()
    shot_id = str(spec.get("shot_id") or "").strip()
    profile_id = str(spec.get("profile") or "").strip() or default_video_profile_id(profiles, load_engine_config())

    if not project_id:
        errors.append("缺少必填字段: project_id")
    if not shot_id:
        errors.append("缺少必填字段: shot_id")
    if shot_id and (Path(shot_id).name != shot_id or shot_id in (".", "..") or any(c in shot_id for c in '/\\:<>"|?*')):
        errors.append("shot_id 必须为有效的单个文件名")
    if profile_id not in profiles:
        errors.append(f"未知 profile '{profile_id}'，可选: {list(profiles.keys())}")
    if errors:
        raise CompileError(errors)

    profile = profiles[profile_id]
    backend = profile["backend"]
    graph = {}
    if backend != "tela":
        template_path = target_dir / profile["template"]
        if not template_path.exists():
            raise CompileError([f"引擎模板缺失: {template_path}"])
        graph = copy.deepcopy(json.loads(template_path.read_text(encoding="utf-8").lstrip("\ufeff")))

    compute_target = spec.get("compute_target", spec.get("target", "auto"))
    if not isinstance(compute_target, str) or not re.fullmatch(r"auto|local:(video|image|tela)|cloud:[a-z0-9][a-z0-9_-]*", compute_target):
        errors.append("无效的 compute_target")
    if backend == "tela" or compute_target == "local:tela":
        from compute_targets import resolve_shot_target
        try:
            cfg = load_engine_config()
            if backend == "tela" and cfg.get("STUDIO_EDITION") != "pro" and profile.get("enabled") is not True:
                raise ValueError("该 Tela 工作流未启用")
            resolve_shot_target(spec, profile, cfg)
        except ValueError as exc:
            errors.append(str(exc))
    if spec.get("backend") == "tela" and backend != "tela":
        errors.append("Tela 后端需要 Tela 工作流")
    if spec.get("backend") and spec["backend"] not in ("remote_http", "local", "cloud", "tela"):
        errors.append("不支持的执行后端")

    output_dir = str(spec.get("output_dir") or "").strip()
    if not output_dir:
        errors.append("缺少必填字段: output_dir（成片落盘目录）")

    seed = int(spec.get("seed") if spec.get("seed") is not None else 2026112201)
    kind = _profile_kind(profile)
    default_aspect = _default_aspect(profile, kind) if kind == "image" else "16:9"
    aspect = str(spec.get("aspect") or default_aspect).strip()
    try:
        width, height = resolve_dimensions(profile, aspect=aspect, width=spec.get("width"), height=spec.get("height"))
    except CompileError as e:
        errors.extend(e.errors)
        width, height = 1344, 768

    mode = profile["mode"]
    fps = int(profile.get("fps", 24))
    max_refs = int(profile.get("max_refs", DEFAULT_MAX_REFS.get(mode, 0)))
    steps = int(profile.get("steps", 8))
    input_files: list[dict[str, Any]] = []
    prompt_zh = str(spec.get("prompt_zh") or "").strip()
    prompt_exec = str(spec.get("prompt_exec") or prompt_zh).strip()
    frames = None
    actual_sec = None

    if mode in ("hybrid", "ref2va", "i2va", "t2v"):
        if not prompt_zh:
            errors.append("缺少必填字段: prompt_zh（完整中文拍摄提示词）")
        if any("speed_slider" in str(node.get("inputs", {}).get("lora_name", "")).lower()
               for node in graph.values() if isinstance(node, dict)):
            errors.append("视频工作流禁用 H3_speed_slider 加速 LoRA")
        if profile.get("uses_speed_slider"):
            lower_all = f"{prompt_zh}\n{prompt_exec}".lower()
            hit = [w for w in FORBIDDEN_SPEED_SLIDER_PHRASES if w in lower_all]
            if hit:
                errors.append(f"profile '{profile_id}' 启用了 speed_slider_1.1，严禁出现慢动作词: {hit}")

        frames, actual_sec = snap_frames(
            duration_sec=spec.get("duration_sec", profile.get("default_duration_sec", 8)),
            frames=spec.get("frames"),
            fps=fps,
        )
        if spec.get("duration_sec") is not None:
            req_sec = float(spec["duration_sec"])
            if abs(actual_sec - req_sec) > 0.35:
                warnings.append(f"请求时长 {req_sec}s 已按 17k+5 网格对齐到 {frames} 帧 ({actual_sec}s @ {fps}fps)")

        norm_refs = _normalize_refs(spec.get("refs"))
        if backend == "tela":
            tela_spec = _compile_tela(profile, spec, norm_refs, input_files, errors, warnings)
            tela_spec.update(width=width, height=height, frames=frames, seed=seed,
                             prompt=spec.get("prompt", prompt_exec), mode=mode)
            steps = tela_spec["steps"]
            if isinstance(tela_spec["knots"], str) and tela_spec["knots"]:
                steps = len(tela_spec["knots"].split(",")) - 1
        elif mode == "ref2va":
            supports_guides = bool(profile.get("supports_keyframe_guides")) or any(
                s.get("key") in ("first_frame", "last_frame") for s in (profile.get("slots") or [])
            )
            if supports_guides:
                guide_first = next((p for k, p in norm_refs if k == "first_frame"), None)
                guide_last = next((p for k, p in norm_refs if k == "last_frame"), None)
                ref_items = [(k, p) for k, p in norm_refs if k not in ("first_frame", "last_frame")]
                if not ref_items and not guide_first and not guide_last and not spec.get("guides"):
                    errors.append("ref2va 模式至少需要 1 张参考图 (refs.image1) 或首尾帧图 (refs.first_frame)")
            else:
                guide_first = None
                guide_last = None
                ref_items = norm_refs
                if not ref_items:
                    errors.append("ref2va 模式至少需要 1 张参考图 (refs.image1)")

            if len(ref_items) > max_refs:
                errors.append(f"ref2va 最多绑定 {max_refs} 张互斥参考图，当前提供了 {len(ref_items)} 张")
            for idx, (slot, raw_p) in enumerate(ref_items[:max_refs]):
                node_id = str(40 + idx)
                if _stage_image_input(raw_p, f"图{idx + 1}", slot, node_id, str(idx), project_id, shot_id, graph, input_files, errors):
                    graph["20"]["inputs"][f"ref_images.ref_image_{idx}"] = [node_id, 0]
            # Prune unused ref image slots & LoadImage nodes cleanly
            node20_inputs = graph["20"]["inputs"]
            for unused_idx in range(len(ref_items), max(max_refs, 9)):
                node20_inputs.pop(f"ref_images.ref_image_{unused_idx}", None)
                graph.pop(str(40 + unused_idx), None)
            if supports_guides:
                _apply_ref2va_keyframe_guides(graph, guide_first, guide_last, spec.get("guides", []),
                                              project_id, shot_id, input_files, errors)
            node20_inputs["prompt"] = prompt_exec
            node20_inputs["width"] = width
            node20_inputs["height"] = height
            node20_inputs["length"] = frames
            node20_ct = str(graph["20"].get("class_type") or "")
            ref_param = next((pm for pm in (profile.get("params") or []) if pm.get("key") == "ref_image_size"), None)
            allowed_sizes = VALID_KI_REF_IMAGE_SIZES if node20_ct == "ki_MiniMaxH3ReferenceToVideo" else VALID_REF_IMAGE_SIZES
            default_ref_size = str(
                (ref_param.get("default") if ref_param else None)
                or node20_inputs.get("ref_image_size")
                or "match"
            ).strip()
            raw_ref_size = spec.get("ref_image_size")
            ref_size = (
                default_ref_size
                if raw_ref_size is None or str(raw_ref_size).strip() == ""
                else str(raw_ref_size).strip()
            )
            if ref_size not in allowed_sizes:
                if node20_ct == "ki_MiniMaxH3ReferenceToVideo":
                    errors.append(
                        f"ref_image_size 不支持 '{ref_size}'，可选 match / 1.2~3.1 / max"
                    )
                else:
                    errors.append(
                        f"ref_image_size 仅支持 match 或 max，不支持 '{ref_size}'（ComfyUI MiniMaxH3ReferenceToVideo 原生枚举无 original）"
                    )
            else:
                node20_inputs["ref_image_size"] = ref_size
                if ref_size == "max" and len(ref_items) > 3:
                    warnings.append(
                        "已开启 ref_image_size=max 且绑定超过 3 张参考图：单张参考图编码 token 会放大数倍、耗时成倍飙升，默认建议保持 match 或精简到 ≤3 张特写图"
                    )

        elif mode == "i2va":
            ref_map = dict(norm_refs)
            ff_slot = "first_frame" if "first_frame" in ref_map else ("image1" if "image1" in ref_map else None)
            lf_slot = (
                "last_frame"
                if "last_frame" in ref_map
                else ("image2" if ff_slot == "image1" and "image2" in ref_map else None)
            )
            if not ff_slot:
                errors.append(f"{profile_id} 模式必须提供首帧图 (refs.first_frame 或 refs.image1)")
            if lf_slot and max_refs < 2:
                errors.append(f"{profile_id} 不支持尾帧槽位")

            frame_bindings = []
            if ff_slot:
                frame_bindings.append(("首帧", ff_slot, ref_map[ff_slot], "40", "ff", "first_frame"))
            if lf_slot and max_refs >= 2:
                frame_bindings.append(("尾帧", lf_slot, ref_map[lf_slot], "41", "lf", "last_frame"))

            for frame_label, slot, raw_p, node_id, tag, input_key in frame_bindings:
                p = Path(raw_p)
                if not p.is_file():
                    errors.append(f"{frame_label}图 {slot} 不存在: {raw_p}")
                elif p.suffix.lower() not in VALID_IMAGE_EXTS:
                    errors.append(f"{frame_label}图格式不支持 ({p.suffix}): {raw_p}")
                else:
                    file_hash = _sha256_short(p)
                    stage_name = f"h3_stage/{_sanitize_token(project_id)}_{_sanitize_token(shot_id)}_{tag}_{file_hash}{p.suffix.lower()}"
                    graph[node_id] = {"class_type": "LoadImage", "inputs": {"image": stage_name}}
                    graph["20"]["inputs"][input_key] = [node_id, 0]
                    input_files.append({
                        "slot": f"{frame_label} ({slot})",
                        "node_id": node_id,
                        "source_path": str(p.resolve()),
                        "stage_name": stage_name,
                        "sha256": file_hash,
                        "size_bytes": p.stat().st_size,
                    })

            if not lf_slot:
                graph["20"]["inputs"].pop("last_frame", None)
                graph.pop("41", None)
            graph["20"]["inputs"]["prompt"] = prompt_exec
            graph["20"]["inputs"]["width"] = width
            graph["20"]["inputs"]["height"] = height
            graph["20"]["inputs"]["length"] = frames
            if profile_id == "fl2va_anime2d_768p":
                for node_id, key in (("12b", "anime_strength"), ("12c", "wushu_strength")):
                    _apply_model_lora(graph, node_id, spec, key, errors, graph[node_id]["inputs"]["lora_name"])

        elif mode == "t2v":
            _inject_t2v_inputs(graph, prompt_exec, width, height, frames)

        if backend != "tela":
            _apply_video_tuning_overrides(graph, spec, profile, steps, errors)
            _inject_seed(graph, seed)

    elif mode in IMAGE_MODES:
        prompt_exec = prompt_exec or prompt_zh
        prompt_zh = prompt_zh or prompt_exec
        if not prompt_exec:
            errors.append("图片工作流必须提供 prompt_exec 或 prompt_zh")

        if mode in ("t2i", "i2i") and spec.get("steps") is not None:
            value = spec["steps"]
            if type(value) is int and 1 <= value <= 50:
                steps = value
            else:
                errors.append("steps 必须是 1 到 50 之间的整数")

        norm_refs = _normalize_refs(spec.get("refs"))
        if mode == "image_edit":
            if not norm_refs or norm_refs[0][0] != "image1":
                errors.append("image_edit 必须提供待编辑主图 (refs.image1)")
            if len(norm_refs) > max_refs:
                errors.append(f"image_edit 最多绑定 {max_refs} 张图片")
            conditioning = graph["32"]["inputs"]
            conditioning.update(prompt=prompt_exec, width=width, height=height)
            ref_nodes = []
            for idx in range(5):
                node_id = str(40 + idx)
                key = f"images.image_{idx + 1}"
                if idx < len(norm_refs):
                    conditioning[key] = [node_id, 0]
                    ref_nodes.append(node_id)
                else:
                    conditioning.pop(key, None)
                    graph.pop(node_id, None)
        elif mode == "i2i":
            if not norm_refs:
                norm_refs = _normalize_refs({key: spec.get(key) for key in ("image1", "first_frame")})
            if len(norm_refs) != 1 or norm_refs[0][0] not in ("image1", "first_frame"):
                errors.append(f"{mode} 必须提供一张图片 (image1 或 first_frame)")
            ref_nodes = ["5"]
        elif mode == "styleref":
            if not norm_refs:
                norm_refs = _normalize_refs({key: spec.get(key) for key in ("image1", "first_frame", "image2")})
            if not norm_refs or norm_refs[0][0] not in ("image1", "first_frame"):
                errors.append("styleref 必须提供画风参考图 (image1 或 first_frame)")
            if len(norm_refs) > max_refs:
                errors.append(f"styleref 最多绑定 {max_refs} 张参考图")
            ref_nodes = ["6"]
            conditioning = graph["7"]["inputs"]
            if len(norm_refs) == 2 and max_refs >= 2 and norm_refs[1][0] == "image2":
                ref_nodes.append("18")
                conditioning["image2"] = ["18", 0]
            else:
                if len(norm_refs) == 2 and norm_refs[1][0] != "image2":
                    errors.append("styleref 第二张参考图必须使用 image2")
                conditioning.pop("image2", None)
                graph.pop("18", None)
        else:
            ref_nodes = []

        for (slot, raw_p), node_id in zip(norm_refs, ref_nodes):
            p = Path(raw_p)
            if not p.is_file():
                errors.append(f"参考图 {slot} 不存在: {raw_p}")
                continue
            if p.suffix.lower() not in VALID_IMAGE_EXTS:
                errors.append(f"参考图 {slot} 格式不支持 ({p.suffix}): {raw_p}")
                continue
            file_hash = _sha256_short(p)
            stage_name = f"h3_stage/{_sanitize_token(project_id)}_{_sanitize_token(shot_id)}_{node_id}_{file_hash}{p.suffix.lower()}"
            graph[node_id]["inputs"]["image"] = stage_name
            input_files.append({
                "slot": slot,
                "node_id": node_id,
                "source_path": str(p.resolve()),
                "stage_name": stage_name,
                "sha256": file_hash,
                "size_bytes": p.stat().st_size,
            })

        params = {param["key"]: param for param in profile.get("params") or []}
        if mode in ("t2i", "i2i", "styleref") and "unet_model" in params:
            _apply_unet_model(graph, spec, params["unet_model"], errors)

        if mode == "t2i":
            if profile_id == "krea2_character_fourview":
                _apply_model_lora(graph, "2", spec, "fourview_strength", errors, graph["2"]["inputs"]["lora_name"])
            if profile_id in ("krea2_t2i", "krea2_character_fourview"):
                name = _profile_choice(spec, params["style_lora"], "none", errors)
                _apply_model_lora(graph, "12", spec, "lora_strength", errors, name)
            if profile_id == "moss_image_anime_t2i":
                _apply_model_lora(graph, "12", spec, "lora_strength", errors, graph["12"]["inputs"]["lora_name"])
            for node in graph.values():
                inputs = node["inputs"]
                ct = node["class_type"]
                if ct == "MiniMaxH3ImageConditioning":
                    inputs.update(prompt=prompt_exec, width=width, height=height)
                elif ct == "CLIPTextEncode" and inputs.get("text") == "__PROMPT__":
                    inputs["text"] = prompt_exec
                elif ct in ("EmptyFlux2LatentImage", "EmptyLatentImage", "ModelSamplingFlux"):
                    inputs.update(width=width, height=height)
                elif ct in ("KSampler", "BasicScheduler") and spec.get("steps") is not None:
                    inputs["steps"] = steps
        elif mode == "i2i":
            graph["6"]["inputs"]["text"] = prompt_exec
            sampler = graph["9"]["inputs"]
            sampler["steps"] = steps
            sampler["denoise"] = _image_number(spec, "denoise", sampler["denoise"], 0.05, 1.0, errors)
            name = spec.get("style_lora", graph["2"]["inputs"]["lora_name"])
            _apply_model_lora(graph, "2", spec, "lora_strength", errors, name)
        elif mode == "styleref":
            graph["7"]["inputs"]["prompt"] = prompt_exec
            for node_id in ("3", "14"):
                graph[node_id]["inputs"].update(width=width, height=height)
            if "lora_strength" in params:
                _apply_model_lora(graph, "2", spec, "lora_strength", errors, graph["2"]["inputs"]["lora_name"])
        _inject_seed(graph, seed)

    elif backend == "tela" and mode in ("upscale", "dub", "extend"):
        refs = spec.get("refs") or {}
        raw = spec.get("input_video") or (refs.get("input_video") if isinstance(refs, dict) else None)
        video = Path(str(raw or ""))
        if not video.is_file() or video.suffix.lower() not in VALID_VIDEO_EXTS:
            raise CompileError(["Tela 需要有效的 input_video 视频文件"])
        if not isinstance(refs, dict) or set(refs) - {"input_video"} or refs.get("input_video", raw) != raw:
            raise CompileError(["Tela 仅接受一个 input_video 槽位"])
        source = str(video.resolve())
        input_files.append(dict(slot="input_video", source_path=source, sha256=_sha256_short(video),
                                size_bytes=video.stat().st_size))
        tela_spec = _compile_tela(profile, spec, [], input_files, errors, warnings)
        tela_spec.update(mode=mode, seed=seed, prompt=prompt_exec)
        if mode == "upscale":
            if tela_spec["upscaler"] not in ("relayvsr", "seedvr2-7b"):
                errors.append("不支持的 Tela upscaler")
            tela_spec.update(input_media=source, prompt="", sampler="none", steps=0, audio=None)
        else:
            if not prompt_exec:
                errors.append("缺少必填字段: prompt_zh")
            tela_spec[mode] = source
            if mode == "extend":
                frames, actual_sec = snap_frames(spec.get("duration_sec", profile["default_duration_sec"]),
                                                 spec.get("frames"), fps)
                tela_spec["frames"] = frames
    elif mode == "upscale":
        raw_v = str(spec.get("input_video") or "").strip()
        if not raw_v:
            errors.append("relayvsr_2k 模式必须提供 input_video 路径")
        else:
            vp = Path(raw_v)
            if not vp.is_file():
                errors.append(f"输入视频不存在: {raw_v}")
            elif vp.suffix.lower() not in VALID_VIDEO_EXTS:
                errors.append(f"输入视频格式不支持 ({vp.suffix}): {raw_v}")
            else:
                vhash = _sha256_short(vp)
                stage_name = f"h3_stage/{_sanitize_token(project_id)}_{_sanitize_token(shot_id)}_{vhash}{vp.suffix.lower()}"
                graph["1"]["inputs"]["file"] = stage_name
                input_files.append({
                    "slot": "输入视频",
                    "node_id": "1",
                    "source_path": str(vp.resolve()),
                    "stage_name": stage_name,
                    "sha256": vhash,
                    "size_bytes": vp.stat().st_size,
                })
        graph["12"]["inputs"]["width"] = width
        graph["12"]["inputs"]["height"] = height
        graph["7"]["inputs"]["noise_seed"] = seed

    if errors:
        raise CompileError(errors)

    out_prefix = f"h3_engine/{_sanitize_token(project_id)}/{_sanitize_token(shot_id)}"
    for node in graph.values():
        if isinstance(node, dict) and node.get("class_type") in ("SaveVideo", "SaveImage"):
            node["inputs"]["filename_prefix"] = out_prefix

    upscale_2k = bool(spec.get("upscale_2k", profile.get("default_upscale_2k", False)))
    if upscale_2k and kind == "video":
        if backend == "tela":
            raise CompileError(["Tela 不含 RelayVSR 2K 超分，请使用 ComfyUI 工作流"])
        if "relayvsr_2k" not in profiles:
            raise CompileError(["启用 2K 超分需要 relayvsr_2k profile"])
        if width == height:
            target = (1920, 1920)
        elif width > height:
            target = (2560, 1440)
        else:
            target = (1440, 2560)
        _append_upscale(graph, target_dir / profiles["relayvsr_2k"]["template"], *target, out_prefix)
    compile_hash = hashlib.sha256(
        json.dumps(tela_spec if backend == "tela" else graph, sort_keys=True, ensure_ascii=False).encode("utf-8")
    ).hexdigest()[:16]

    return {
        "project_id": project_id,
        "shot_id": shot_id,
        "profile": profile_id,
        "profile_label": profile["label"],
        "compute_target": compute_target,
        "default_target": profile["default_target"],
        **{key: profile[key] for key in ("target_chain", "vram_tier", "tolerations", "local_tiled_vae") if key in profile},
        "backend": backend,
        "mode": mode,
        "media_type": "image" if kind == "image" else "video",
        "aspect": aspect,
        "width": width,
        "height": height,
        "fps": fps,
        "frames": frames,
        "actual_duration_sec": actual_sec,
        "steps": steps,
        "sampler": tela_spec["sampler"] if backend == "tela" else str(profile.get("sampler", "euler")),
        "seed": seed,
        "upscale_2k": upscale_2k,
        "prompt_zh": prompt_zh,
        "prompt_exec": prompt_exec,
        "output_dir": str(Path(output_dir).resolve()),
        "output_prefix": out_prefix,
        "input_files": input_files,
        "warnings": warnings,
        "compile_hash": compile_hash,
        "graph": graph,
        **({"tela_spec": tela_spec} if backend == "tela" else {}),
    }


def compile_batch(payload: dict[str, Any], profiles_dir: Path | None = None) -> dict[str, Any]:
    """Compile either a single Shot Spec dict or a batch dict with `shots: [...]`."""
    if "shots" in payload and isinstance(payload["shots"], list):
        raw_shots = payload["shots"]
        title = str(payload.get("title") or payload.get("project_id") or "未命名批次")
        base_project = payload.get("project_id")
        base_output = payload.get("output_dir")
    else:
        raw_shots = [payload]
        title = str(payload.get("title") or f"{payload.get('project_id', '')}/{payload.get('shot_id', '')}")
        base_project = None
        base_output = None

    if not raw_shots:
        raise CompileError(["批次中至少需要 1 个镜头 (shots 不能为空)"])

    compiled: list[dict[str, Any]] = []
    all_errors: list[str] = []
    for idx, item in enumerate(raw_shots, 1):
        merged = dict(item)
        if base_project and not merged.get("project_id"):
            merged["project_id"] = base_project
        if base_output and not merged.get("output_dir"):
            merged["output_dir"] = base_output
        try:
            compiled.append(compile_shot(merged, profiles_dir=profiles_dir))
        except CompileError as exc:
            sid = merged.get("shot_id") or f"#{idx}"
            for e in exc.errors:
                all_errors.append(f"[{sid}] {e}")

    if all_errors:
        raise CompileError(all_errors)

    project_id = compiled[0]["project_id"]
    return {
        "project_id": project_id,
        "title": title,
        "shot_count": len(compiled),
        "shots": compiled,
    }
