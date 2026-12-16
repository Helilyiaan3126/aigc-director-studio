"""Profile and ComfyUI graph management in the engine's profiles directory."""
import json
import os
import re
import tempfile
from pathlib import Path
from uuid import uuid4

import compiler
from autodl_power import ConflictError
from cloud_preflight import MODEL_FIELD_NAMES

_FIELDS = set("""label summary enabled pro_enabled order default_target version tags notes steps sampler fps
max_refs supports_keyframe_guides default_duration_sec default_upscale_2k uses_speed_slider presets params slots hints""".split())


def _id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{1,63}", value):
        raise ValueError("无效的工作流 ID")
    return value


def _path(root, name):
    path = root / name
    if Path(name).name != name or path.resolve().parent != root.resolve():
        raise ValueError("无效的工作流路径")
    return path


def _read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def _write(path, value):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        tmp = Path(stream.name)
    try:
        tmp.write_bytes(value)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def _encode(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def _validate(graph):
    if not isinstance(graph, dict) or not graph or not all(
        isinstance(node, dict) and isinstance(node.get("class_type"), str) and node["class_type"].strip()
        and isinstance(node.get("inputs"), dict) for node in graph.values()
    ):
        raise ValueError("graph 必须是包含 class_type 和 inputs 的节点字典")


def _record(manifest, graph):
    schema = compiler.build_profile_schema(manifest)
    if manifest.get("backend") == "tela":
        options = manifest["tela"]
        models = (list(options["upscaler_models"].values()) if options.get("upscaler_models")
                  else [options["checkpoint"], *options.get("loras", [])])
        return dict(schema, schema=schema, template=None, node_count=0, node_types=["TelaEngine"],
                    model_refs=models, is_core_friend=False)
    models = {v for node in graph.values() for k, v in node["inputs"].items()
              if isinstance(v, str) and (k in MODEL_FIELD_NAMES or v.lower().endswith(
                  (".safetensors", ".pth", ".pt", ".ckpt", ".gguf", ".onnx", ".bin")))}
    return dict(schema, schema=schema, template=manifest["template"], node_count=len(graph),
                node_types=sorted({n["class_type"] for n in graph.values()}), model_refs=sorted(models),
                is_core_friend=schema["enabled"])


@compiler.profile_lock
def get_workflow(profile_id, profiles_dir=None):
    root = profiles_dir or compiler.PROFILES_DIR
    manifest = _read(_path(root, _id(profile_id) + ".profile.json"))
    graph = {} if manifest.get("backend") == "tela" else _read(_path(root, manifest["template"]))
    return dict(workflow=_record(manifest, graph), manifest=manifest, graph=graph)


@compiler.profile_lock
def list_workflows(profiles_dir=None):
    return [get_workflow(pid, profiles_dir)["workflow"]
            for pid in compiler.load_profiles(profiles_dir, include_disabled=True)]


def _shared(root, manifest_path, template):
    return any(p != manifest_path and _read(p).get("template") == template for p in root.glob("*.profile.json"))


def _save(root, manifest, graph, *, write_graph):
    _validate(graph)
    result = dict(workflow=_record(manifest, graph), manifest=manifest, graph=graph)
    manifest_path = _path(root, manifest["id"] + ".profile.json")
    graph_path = _path(root, manifest["template"])
    if write_graph:
        previous = graph_path.read_bytes() if graph_path.exists() else None
        _write(graph_path, _encode(graph))
    try:
        _write(manifest_path, _encode(manifest))
    except OSError:
        if write_graph:
            if previous is None:
                graph_path.unlink()
            else:
                _write(graph_path, previous)
        raise
    return result


def _fields(payload, allowed):
    fields = payload.get("manifest", payload)
    if not isinstance(fields, dict):
        raise ValueError("manifest 必须为对象")
    result = {k: v for k, v in fields.items() if k in allowed}
    for key in ("enabled", "pro_enabled"):
        if key in result and not isinstance(result[key], bool):
            raise ValueError(f"{key} 必须为布尔值")
    if "tags" in result and not (isinstance(result["tags"], list) and all(isinstance(v, str) for v in result["tags"])):
        raise ValueError("tags 必须为字符串数组")
    return result


@compiler.profile_lock
def create_workflow(payload, profiles_dir=None):
    root = profiles_dir or compiler.PROFILES_DIR
    fields = _fields(payload, _FIELDS | {"id", "mode", "kind"})
    pid = _id(payload.get("id") or fields.get("id"))
    if any(_path(root, pid + ext).exists() for ext in (".profile.json", ".api.json")):
        raise ConflictError("工作流 ID 已存在")
    source = get_workflow(payload["clone_from"], root) if payload.get("clone_from") else {}
    if source.get("manifest", {}).get("backend") == "tela":
        raise ValueError("Tela 工作流不支持 ComfyUI 节点克隆")
    manifest = dict(source.get("manifest") or {"mode": "ref2va", "enabled": False})
    if source:
        manifest["enabled"] = False
        manifest["pro_enabled"] = True
    manifest.update(fields)
    manifest.update(id=pid, template=pid + ".api.json")
    manifest.setdefault("label", pid)
    return _save(root, manifest, payload.get("graph", source.get("graph")), write_graph=True)


@compiler.profile_lock
def update_workflow(profile_id, payload, profiles_dir=None):
    root = profiles_dir or compiler.PROFILES_DIR
    current = get_workflow(profile_id, root)
    old = current["manifest"]
    manifest = {**old, **_fields(payload, _FIELDS)}
    if old.get("backend") == "tela":
        if "graph" in payload:
            raise ValueError("Tela 工作流不支持 ComfyUI 节点编辑")
        _write(_path(root, profile_id + ".profile.json"), _encode(manifest))
        return get_workflow(profile_id, root)
    graph_changed = "graph" in payload and payload["graph"] != current["graph"]
    if not graph_changed:
        return _save(root, manifest, current["graph"], write_graph=False)
    shared = _shared(root, root / (profile_id + ".profile.json"), old["template"])
    # Publish a combined metadata/graph update by switching a single manifest pointer.
    if shared or manifest != old:
        manifest["template"] = profile_id + "-" + uuid4().hex + ".api.json"
    result = _save(root, manifest, payload["graph"], write_graph=True)
    if not shared and manifest["template"] != old["template"]:
        _path(root, old["template"]).unlink(missing_ok=True)
    return result


@compiler.profile_lock
def delete_workflow(profile_id, profiles_dir=None):
    root = profiles_dir or compiler.PROFILES_DIR
    path = _path(root, _id(profile_id) + ".profile.json")
    manifest = _read(path)
    if manifest.get("enabled", True):
        raise ConflictError("请先在好友版禁用工作流")
    if manifest.get("backend") == "tela":
        path.unlink()
        return {"ok": True, "id": profile_id}
    template = _path(root, manifest["template"])
    shared = _shared(root, path, template.name)
    path.unlink()
    if not shared:
        try:
            template.unlink(missing_ok=True)
        except OSError:
            _write(path, _encode(manifest))
            raise
    return {"ok": True, "id": profile_id}
