"""Lightweight cloud workflow preflight against live ComfyUI /object_info."""
from __future__ import annotations

import argparse
import compiler
import json
import re
import sys
from pathlib import Path
from typing import Any

SRC_DIR = Path(__file__).resolve().parent
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

from autodl_power import (  # noqa: E402
    AUTODL_MANAGER,
    AutodlProClient,
    _comfy_get_json,
    extract_service_url,
    mask_host,
    mask_uuid,
)
from compiler import build_profile_schema, load_profiles  # noqa: E402
from engine_settings import configure_console, load_engine_config  # noqa: E402

MODEL_FIELD_NAMES = frozenset({
    "unet_name",
    "clip_name",
    "vae_name",
    "lora_name",
    "upscaler_model",
    "tiny_vae",
    "adapter",
    "ckpt_name",
})
MEDIA_UPLOAD_FIELDS = frozenset({"image", "file"})


def extract_combo_options(field_spec: Any) -> list[str] | None:
    """Return allowed scalar option strings for classic or V3 COMBO specs, else None."""
    if not isinstance(field_spec, list) or not field_spec:
        return None
    first = field_spec[0]
    raw_items: list[Any] | None = None
    if isinstance(first, list):
        raw_items = first
    elif first == "COMBO" and len(field_spec) > 1 and isinstance(field_spec[1], dict):
        opts = field_spec[1].get("options")
        if isinstance(opts, list):
            raw_items = opts
    if raw_items is None:
        return None
    if all(isinstance(x, dict) and "key" in x for x in raw_items) and raw_items:
        return [str(x["key"]) for x in raw_items]
    if all(isinstance(x, (str, int, float, bool)) for x in raw_items):
        return [str(x) for x in raw_items]
    return None


def _is_autogrow_spec(field_spec: Any) -> bool:
    if not isinstance(field_spec, list) or not field_spec:
        return False
    first = field_spec[0]
    if isinstance(first, str) and "AUTOGROW" in first.upper():
        return True
    if len(field_spec) > 1 and isinstance(field_spec[1], dict) and "template" in field_spec[1]:
        return True
    return False


def _node_field_specs(node_info: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    inp = node_info.get("input") or {}
    req = inp.get("required") or {}
    opt = inp.get("optional") or {}
    all_fields: dict[str, Any] = {}
    all_fields.update(opt)
    all_fields.update(req)
    return req, all_fields


def validate_graph_against_object_info(
    graph: dict[str, Any],
    object_info: dict[str, Any],
    *,
    profile_schema: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Validate every node, required input, combo value, and model name against ComfyUI /object_info."""
    missing_nodes: list[dict[str, str]] = []
    missing_models: list[dict[str, str]] = []
    invalid_enums: list[dict[str, Any]] = []
    missing_required_inputs: list[dict[str, Any]] = []
    seen_missing_nodes: set[str] = set()

    for node_id, node in graph.items():
        if not isinstance(node, dict):
            continue
        class_type = str(node.get("class_type") or "").strip()
        if not class_type:
            continue
        node_spec = object_info.get(class_type)
        if not isinstance(node_spec, dict):
            if class_type not in seen_missing_nodes:
                seen_missing_nodes.add(class_type)
                missing_nodes.append({"node_id": str(node_id), "class_type": class_type})
            continue

        inputs = node.get("inputs") or {}
        req_fields, all_fields = _node_field_specs(node_spec)

        for req_key, req_spec in req_fields.items():
            if _is_autogrow_spec(req_spec):
                continue
            if req_key in inputs:
                continue
            if any(k.startswith(f"{req_key}.") for k in inputs):
                continue
            missing_required_inputs.append({
                "node_id": str(node_id),
                "class_type": class_type,
                "field": req_key,
            })

        for field, value in inputs.items():
            if isinstance(value, list):
                continue
            if isinstance(value, str) and value.startswith("__") and value.endswith("__"):
                continue
            if class_type.startswith("Load") and field in MEDIA_UPLOAD_FIELDS:
                continue
            if field not in all_fields:
                continue
            options = extract_combo_options(all_fields[field])
            if options is None:
                continue
            str_val = str(value)
            if str_val not in options:
                if field in MODEL_FIELD_NAMES:
                    missing_models.append({
                        "node_id": str(node_id),
                        "class_type": class_type,
                        "field": field,
                        "value": str_val,
                    })
                else:
                    invalid_enums.append({
                        "node_id": str(node_id),
                        "class_type": class_type,
                        "field": field,
                        "value": str_val,
                        "allowed": options[:25],
                    })

    if profile_schema and profile_schema.get("mode") == "ref2va" and "20" in graph:
        node20 = graph.get("20") or {}
        ct20 = str(node20.get("class_type") or "")
        spec20 = object_info.get(ct20)
        if isinstance(spec20, dict):
            _, fields20 = _node_field_specs(spec20)
            remote_opts = extract_combo_options(fields20.get("ref_image_size"))
            ref_param = next(
                (pm for pm in (profile_schema.get("params") or []) if pm.get("key") == "ref_image_size"),
                None,
            )
            if remote_opts is not None and ref_param and isinstance(ref_param.get("options"), list):
                for opt_val in ref_param["options"]:
                    if str(opt_val) not in remote_opts:
                        invalid_enums.append({
                            "node_id": "20",
                            "class_type": ct20,
                            "field": "ref_image_size(profile)",
                            "value": str(opt_val),
                            "allowed": remote_opts[:25],
                        })

        has_guide_slots = bool(profile_schema.get("supports_keyframe_guides")) or any(
            isinstance(s, dict) and s.get("key") in ("first_frame", "last_frame")
            for s in (profile_schema.get("slots") or [])
        )
        if has_guide_slots and "MiniMaxH3AddGuide" not in object_info and "MiniMaxH3AddGuide" not in seen_missing_nodes:
            seen_missing_nodes.add("MiniMaxH3AddGuide")
            missing_nodes.append({"node_id": "20b(optional)", "class_type": "MiniMaxH3AddGuide"})

    ok = not (missing_nodes or missing_models or invalid_enums or missing_required_inputs)
    return {
        "ok": ok,
        "missing_nodes": missing_nodes,
        "missing_models": missing_models,
        "invalid_enums": invalid_enums,
        "missing_required_inputs": missing_required_inputs,
    }


def resolve_target_comfy_url(cfg, target=None, explicit_url=None, *, tela_only=False):
    from compute_targets import cloud_slots, local_url

    target = target or "cloud:auto"
    if target in ("local:video", "local:image"):
        url = (explicit_url or local_url(cfg, target) or "").strip().rstrip("/")
        if not url:
            return None, f"{target} 未配置或本机显卡未启用"
        return url, f"本机 ComfyUI ({target})"
    if target not in ("auto", "cloud:auto") and target not in ["cloud:" + s for s in cloud_slots(cfg)]:
        raise ValueError("预检目标无效或未配置")
    """Find a currently reachable ComfyUI endpoint without waking a sleeping GPU."""
    if explicit_url and explicit_url.strip():
        return explicit_url.strip().rstrip("/"), "参数指定"

    def reachable(url):
        status, _ = _comfy_get_json(url, "/tela/health" if tela_only else "/history?max_items=1", cfg, timeout=6)
        return 200 <= status < 300 or (tela_only and status == 404)

    names = cloud_slots(cfg, include_manual=False) if target in ("auto", "cloud:auto") else [target.split(":")[1]]
    for slot in names:
        url = str(cfg.get(f"REMOTE_COMFY_{slot.upper()}_URL") or "").strip().rstrip("/")
        if url and reachable(url):
            return url, f"静态地址({slot})"

    if AUTODL_MANAGER.is_configured(cfg):
        token = str(cfg.get("AUTODL_TOKEN") or "").strip()
        host = str(cfg.get("AUTODL_API_HOST") or "www.autodl.art").strip()
        client = AutodlProClient(token, host=host, timeout=15)
        for slot, uid in AUTODL_MANAGER.configured_slots(cfg):
            if slot not in names:
                continue
            try:
                st = str(client.get_status(uid) or "").strip().lower()
            except Exception:
                continue
            if st == "running":
                try:
                    snap = client.get_snapshot(uid)
                    url = extract_service_url(snap)
                    if url and reachable(url):
                        return url, f"AutoDL运行中实例({slot} {mask_uuid(uid)})"
                except Exception:
                    continue
        return None, "AutoDL 实例当前处于关机/未就绪状态（未主动开机）"

    return None, "未配置或云端无响应"


def resolve_live_comfy_url(cfg, explicit_url=None):
    return resolve_target_comfy_url(cfg, explicit_url=explicit_url)


def fetch_object_info(base_url: str, cfg: dict[str, Any], timeout: int = 30) -> dict[str, Any]:
    status, data = _comfy_get_json(base_url, "/object_info", cfg, timeout=timeout)
    if not (200 <= status < 300) or not isinstance(data, dict):
        raise RuntimeError(f"拉取云端 /object_info 失败 (HTTP {status})")
    return data


@compiler.profile_lock
def _resolve_targets(
    targets: list[str],
    *,
    include_disabled: bool,
) -> list[tuple[str, dict[str, Any], dict[str, Any] | None]]:
    all_profiles = load_profiles(include_disabled=True)
    items: list[tuple[str, dict[str, Any], dict[str, Any] | None]] = []

    selected = all_profiles if targets else load_profiles(include_disabled=include_disabled)
    for raw in targets or selected:
        if raw in selected:
            pdata = selected[raw]
            graph = {}
            if pdata.get("backend") != "tela":
                tpl_path = compiler.PROFILES_DIR / pdata["template"]
                graph = json.loads(tpl_path.read_text(encoding="utf-8-sig"))
            items.append((raw, graph, build_profile_schema(pdata)))
        else:
            fp = Path(raw)
            if not fp.is_file():
                raise FileNotFoundError(f"未找到 profile 或工作流文件: {raw}")
            graph = json.loads(fp.read_text(encoding="utf-8").lstrip("\ufeff"))
            items.append((str(fp), graph, None))
    return items


def run_preflight(
    targets: list[str] | None = None,
    *,
    include_all: bool = False,
    explicit_url: str | None = None,
    cfg: dict[str, Any] | None = None,
    target: str | None = None,
    draft_graph: dict[str, Any] | None = None,
    draft_manifest: dict[str, Any] | None = None,
) -> dict[str, Any]:
    active_cfg = cfg if cfg is not None else load_engine_config()
    if draft_graph is not None:
        name = (targets[0] if targets else None) or (draft_manifest.get("id") if isinstance(draft_manifest, dict) else None) or "draft"
        schema = build_profile_schema(draft_manifest) if isinstance(draft_manifest, dict) and draft_manifest.get("id") and draft_manifest.get("label") else None
        items = [(str(name), draft_graph, schema)]
    else:
        items = _resolve_targets(list(targets or []), include_disabled=include_all or target == "local:tela")
    from compute_targets import _has_tela_bin, cloud_slots, tela_available
    tela_results = [dict(target=name, backend="tela", ok=tela_available(active_cfg), missing_nodes=[],
                         note="Tela 独立后端，跳过 ComfyUI 节点检查")
                    for name, _, schema in items if schema and schema.get("backend") == "tela"]
    items = [item for item in items if (item[2] or {}).get("backend") != "tela"]
    if target == "local:tela":
        profiles = load_profiles(include_disabled=True)
        directory = active_cfg.get("TELA_MODELS")
        for row in tela_results:
            settings = profiles.get(row["target"], {}).get("tela", {})
            names = [settings.get("checkpoint"), "minimax_h3_video_vae_fp16.safetensors", *settings.get("loras", [])]
            if settings.get("upscaler_models"):
                names = [settings["upscaler_models"][settings["upscaler"]]]
            paths = [re.sub(r":-?[0-9.]+(?::(?:fold|branch|ref))?$", "", n) for n in names if n]
            row["binaryReady"] = _has_tela_bin(active_cfg)
            row["missing_models"] = [p for p in paths if not directory or not (Path(directory) / p).is_file()
                                     and not any(x.is_file() for x in Path(directory).rglob(Path(p).name))]
            row["ok"] = row["ok"] and row["binaryReady"] and not row["missing_models"]
    if target == "local:tela" or (target is None and not explicit_url and not cloud_slots(active_cfg) and tela_results and not items):
        return dict(ok=bool(tela_results) and all(r["ok"] for r in tela_results), reachable=None,
                    source="Tela 配置检查", maskedHost="", results=tela_results)
    live_url, source_desc = resolve_target_comfy_url(active_cfg, target, explicit_url, tela_only=bool(tela_results and not items))
    if not live_url:
        for row in tela_results:
            row.update(ok=False, note=source_desc)
        return {
            "ok": False,
            "reachable": False,
            "source": source_desc,
            "maskedHost": "",
            "results": tela_results,
        }

    trusted_urls = {str(active_cfg.get(key) or "").rstrip("/") for key in ("REMOTE_COMFY_PRIMARY_URL", "REMOTE_COMFY_BACKUP_URL")}
    if (target or "").startswith("local:") or (explicit_url and live_url not in trusted_urls):
        active_cfg = dict(active_cfg, REMOTE_COMFY_TOKEN="")
    if tela_results:
        status, health = _comfy_get_json(live_url, "/tela/health", active_cfg, timeout=10)
        profiles = load_profiles(include_disabled=True)
        for row in tela_results:
            row.update(ok=False, missing_models=[], invalid_enums=[], missing_required_inputs=[])
            if status != 200 or not isinstance(health, dict) or not health.get("ok"):
                row.update(missing_nodes=[{"node_id": "gateway", "class_type": "TelaGateway(/tela/health)"}],
                           note="云端实例未部署 6006 统一薄网关")
                continue
            settings = (draft_manifest or profiles[row["target"]]).get("tela", {})
            models = health.get("models") or {}
            video = ["minimax_h3_video_vae_fp16.safetensors"]
            required = [("vae", video), ("vae", ["minimax_h3_audio_vae_fp32.safetensors"]),
                        ("text_encoders", ["qwen3vl_32b_minimax_h3_int8_convrot.safetensors"])]
            checkpoint = settings.get("checkpoint")
            if checkpoint and not (health.get("checkpoint_fallbacks") or {}).get(checkpoint):
                required.append(("diffusion_models", [checkpoint]))
            for lora in settings.get("loras", []):
                required.append(("loras", [re.sub(r":-?[0-9.]+(?::(?:fold|branch|ref))?$", "", lora)]))
            if settings.get("upscaler_models"):
                required = [("upscale_models", [settings["upscaler_models"][settings["upscaler"]]])]
            for field, choices in required:
                present = models.get(field, [])
                if field == "upscale_models":
                    present = present + models.get("diffusion_models", [])
                if not any(name == entry or Path(entry).name == Path(name).name for name in choices for entry in present):
                    row["missing_models"].append(dict(node_id="tela", class_type="TelaEngine", field=field,
                                                      value=" / ".join(choices)))
            row["binaryReady"] = bool(health.get("tela_bin_ready"))
            row["note"] = "云端 Tela 模型检查" if row["binaryReady"] else "云端 Tela 可执行文件未就绪"
            row["ok"] = row["binaryReady"] and not row["missing_models"]
    try:
        obj_info = fetch_object_info(live_url, active_cfg, timeout=30) if items else {}
    except RuntimeError:
        return {
            "ok": False,
            "reachable": False,
            "source": f"{source_desc} 未启动或无法连通",
            "maskedHost": mask_host(live_url),
            "results": tela_results,
        }
    results = tela_results
    all_ok = all(r["ok"] for r in results)
    for name, graph, schema in items:
        res = validate_graph_against_object_info(graph, obj_info, profile_schema=schema)
        if not res["ok"]:
            all_ok = False
        results.append({"target": name, **res})

    return {
        "ok": all_ok,
        "reachable": True,
        "source": source_desc,
        "maskedHost": mask_host(live_url),
        "nodeCount": len(obj_info),
        "results": results,
    }


def main(argv: list[str] | None = None) -> int:
    configure_console()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("targets", nargs="*", help="Profile IDs or paths to .api.json files")
    parser.add_argument("--all", action="store_true", help="Check all profiles including disabled ones")
    parser.add_argument("--target", help="Compute target: local:video | local:image | cloud:primary | cloud:backup | cloud:auto")
    parser.add_argument("--url", help="Explicit ComfyUI base URL")
    parser.add_argument("--json", action="store_true", help="Output machine-readable JSON")
    args = parser.parse_args(argv)

    try:
        report = run_preflight(args.targets, include_all=args.all, explicit_url=args.url, target=args.target)
    except Exception as exc:
        if args.json:
            print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False, indent=2))
        else:
            print(f"[预检失败] {exc}", file=sys.stderr)
        return 2

    if not report["reachable"]:
        if args.json:
            print(json.dumps(report, ensure_ascii=False, indent=2))
        else:
            print(f"[无法连接云端 ComfyUI] {report['source']}")
            print("提示：若云端显卡当前处于待机省钱状态，可先开机（或传 --url）后再跑预检。")
        return 2

    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0 if report["ok"] else 1

    print(
        f"云端 ComfyUI 预检：{report['source']} ({report['maskedHost'] or '***'}) · 已加载节点 {report['nodeCount']} 个"
    )
    for item in report["results"]:
        if item["ok"]:
            print(f"[通过] {item['target']}")
            continue
        print(f"[缺件/异常] {item['target']}")
        if item.get("note"):
            print(f"  - {item['note']}")
        for m in item["missing_nodes"]:
            print(f"  - 缺节点 {m['class_type']} (node {m['node_id']})")
        for m in item["missing_models"]:
            print(f"  - 缺权重 {m['value']} ({m['class_type']}.{m['field']}, node {m['node_id']})")
        for m in item["invalid_enums"]:
            print(f"  - 枚举不兼容 {m['class_type']}.{m['field']}={m['value']!r} (可用: {m['allowed']})")
        for m in item["missing_required_inputs"]:
            print(f"  - 缺必填参数 {m['class_type']}.{m['field']} (node {m['node_id']})")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
