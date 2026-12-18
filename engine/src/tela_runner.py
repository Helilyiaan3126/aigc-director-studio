"""Local Tela HTTP daemon and one-shot command-line execution."""
import atexit
from fractions import Fraction
import http.client
import json
import os
import re
import signal
import sys
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from typing import Any
import uuid
from urllib.parse import quote, urlsplit

# Reuse the standalone gateway's stdlib-only Tela protocol.
sys.path.append(str(Path(__file__).resolve().parents[2] / "scripts/autodl"))
from cloud_gateway_6006 import (NATIVE_SAMPLING, normalize_pins, resolve_extend_arg, resolve_upscaler_arg,
                                validate_tela_models, video_job, video_quant, video_shift)

import local_hardware
import remote_http_runner as remote
from autodl_power import _comfy_get_json
from comfy_progress import Progress

from compute_targets import tela_available
from review_store import now_iso

ENGINE_OPTIONS = ("checkpoint", "shift", "knots", "guidance", "slg", "spark", "spark_topk",
                  "spark_warmup", "step_cache", "step_cache_thresh", "ref_tokens", "ref_vlm_drop",
                  "window_frames", "window_overlap", "window_blend", "window_rope", "qkv_chunk", "ram_budget")
START_OPTIONS = ENGINE_OPTIONS + ("sampler", "steps", "cfg", "ref_cache", "vram_budget", "crf", "pix_fmt")
FRAME_OPTIONS = ("pins", "keyframe_until")
METRICS = "wall_ms dit_ms encode_ms pack_ms restore_ms sample_ms decode_ms io_ms cache_hit frames width height audio_samples audio_rate".split()


def _request(url, route, timeout, *, post=False, data=None):
    parts = urlsplit(url)
    cls = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
    conn = cls(parts.hostname, parts.port, timeout=timeout)
    try:
        body = json.dumps(data, ensure_ascii=False).encode() if data is not None else None
        conn.request("POST" if post else "GET", parts.path.rstrip("/") + route, body,
                     {"Content-Type": "application/json"} if body else {})
        resp = conn.getresponse()
        raw = resp.read().decode("utf-8", "replace")
        if not 200 <= resp.status < 300:
            raise RuntimeError(f"Tela {route} HTTP {resp.status}: {raw[-2000:]}")
        result = json.loads(raw)
        if result.get("ok") is False:
            raise RuntimeError(f"Tela {route}: {result.get('error')}")
        return result
    finally:
        conn.close()


def free_vram(url, cfg):
    start = time.monotonic()
    result = _request(url, "/free", cfg.get("job_timeout", 7200), post=True)
    result.setdefault("free_ms", round((time.monotonic() - start) * 1000))
    return result


def _options(spec, keys):
    args = []
    for key in keys:
        value = spec.get(key)
        if value is not None and value != "":
            if isinstance(value, list):
                value = ",".join(map(str, value))
            args.extend(("--" + key.replace("_", "-"), str(value)))
    return args


def _total_vram_mb() -> int:
    return local_hardware.get_local_hardware()["vramTotalMb"]


def _total_ram_gb() -> float:
    return local_hardware.get_local_hardware()["ramTotalGb"]


def _resolve_vram_budget(spec: dict[str, Any]) -> str:
    raw = str(spec.get("vram_budget") or "auto").strip().lower()
    if raw and raw != "auto":
        return raw
    if os.name == "nt":
        total = _total_vram_mb()
        if 9800 <= total < 13500:
            return "8gb"
    return "auto"


def _resolve_preload_codecs(spec):
    raw = str(spec.get("preload_codecs") or "auto").strip().lower()
    if raw in ("on", "off"):
        return raw
    return "off" if _total_ram_gb() < 44.0 else "on"


def effective_video_spec(spec):
    """Apply hardware and pin locks to previously compiled jobs as well."""
    if spec.get("upscaler"):
        return spec
    effective = dict(spec, cfg=1.0, quant=video_quant(spec["quant"]))
    pins, _ = normalize_pins(spec.get("pins"))
    if pins:
        effective.update(NATIVE_SAMPLING, loras=[], pins=pins)
    else:
        effective.pop("pins", None)
    validate_tela_models(effective.get("checkpoint"), effective["loras"])
    effective["shift"] = video_shift(effective.get("shift"), effective["loras"])
    return effective


def _command(command, spec, cfg):
    if not cfg.get("TELA_BIN"):
        raise ValueError("请配置 Tela 可执行文件 TELA_BIN")
    effective = dict(effective_video_spec(spec), vram_budget=_resolve_vram_budget(spec))
    if effective.get("knots"):
        effective.pop("steps", None)
    args = [cfg["TELA_BIN"], command]
    if cfg.get("TELA_MODELS"):
        args.extend(("--models", cfg["TELA_MODELS"]))
    if command == "render":
        args.extend(("--metadata", spec.get("metadata", "sidecar")))
        render_spec = dict(spec)
        if render_spec.get("upscaler"):
            render_spec["upscaler"] = resolve_upscaler_arg(render_spec["upscaler"], cfg.get("TELA_MODELS"))
        if render_spec.get("extend"):
            render_spec["extend"] = resolve_extend_arg(render_spec["extend"])
        args.extend(_options(render_spec, ("upscaler", "extend", "dub")))
        if spec.get("input_media"):
            args.extend(("-i", spec["input_media"]))
            if spec.get("upscaler"):
                return args
    args.extend(_options(effective, START_OPTIONS))
    if command == "serve":
        args.append("--allow-local-paths")
        args.extend(("--preload-codecs", _resolve_preload_codecs(effective)))
    for quant in effective["quant"]:
        args.extend(("--quant", quant))
    args.extend(("--lora", "none"))
    for lora in effective["loras"]:
        args.extend(("--lora", lora))
    return args


def _ready(url):
    health = _request(url, "/health", 2)
    return health.get("ready", health.get("status") == "ok")


class TelaServerManager:
    def __init__(self):
        self.lock = threading.RLock()
        self.process = self.log = self.signature = None

    def stop_managed(self):
        with self.lock:
            if self.process is not None:
                if self.process.poll() is None:
                    try:
                        if os.name == "nt":
                            self.process.send_signal(signal.CTRL_BREAK_EVENT)
                        else:
                            self.process.terminate()
                    except OSError:
                        self.process.terminate()
                    try:
                        self.process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        self.process.kill()
                        self.process.wait()
                self.process = None
            if self.log is not None:
                self.log.close()
                self.log = None
            self.signature = None

    def ensure(self, url, spec, cfg):
        start = time.monotonic()
        args = _command("serve", spec, cfg) if cfg.get("TELA_BIN") else []
        signature = (url, args)
        if self.process and (self.signature != signature or self.process.poll() is not None):
            self.stop_managed()
        try:
            if _ready(url):
                return None
            external = self.process is None
        except (OSError, ValueError, RuntimeError, http.client.HTTPException):
            external = False
        started = False
        if self.process is None and not external:
            parts = urlsplit(url)
            if not args or parts.hostname not in ("localhost", "127.0.0.1", "::1"):
                raise RuntimeError("Tela 服务离线，无法在该地址启动本机服务")
            self.log = tempfile.TemporaryFile()
            try:
                self.process = subprocess.Popen(args + ["--listen", parts.netloc], stdout=self.log,
                                                creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0),
                                                stderr=subprocess.STDOUT, env=dict(os.environ, TELA_OVERWRITE="1"))
            except OSError:
                self.stop_managed()
                raise
            self.signature = signature
            started = True
        while time.monotonic() - start < cfg.get("tela_start_timeout", 180):
            if self.process and self.process.poll() is not None:
                break
            try:
                if _ready(url):
                    return round((time.monotonic() - start) * 1000) if started else None
            except (OSError, ValueError, RuntimeError, http.client.HTTPException):
                pass
            time.sleep(.25)
        diagnostic = ""
        if self.log:
            self.log.seek(max(0, os.fstat(self.log.fileno()).st_size - 4000))
            diagnostic = self.log.read(4000).decode(errors="replace")
        self.stop_managed()
        raise RuntimeError(f"Tela 服务启动失败或超时: {diagnostic}")


_MANAGER = TelaServerManager()
stop_managed = _MANAGER.stop_managed
atexit.register(stop_managed)


def run_cli(spec, cfg, out):
    spec = effective_video_spec(spec)
    args = _command("render", spec, cfg)
    if not spec.get("input_media"):
        args.extend(_options(spec, ("width", "height", "frames", "seed", "audio", "first_frame", "last_frame") + FRAME_OPTIONS))
    for ref in spec.get("refs", []):
        args.extend(("--ref", ref))
    with tempfile.TemporaryDirectory(dir=out.parent) as directory:
        for key in ("prompt", "prompt_neg"):
            if spec.get(key):
                path = Path(directory, key + ".txt")
                path.write_bytes(spec[key].encode("utf-8"))
                args.extend(("--" + key.replace("_", "-"), "@" + str(path)))
        proc = subprocess.run(args + ["--preview", "off", "-o", str(out)], capture_output=True,
                              env=dict(os.environ, TELA_OVERWRITE="1", TELA_OFFLINE="1"), timeout=cfg.get("job_timeout", 7200))
    log = proc.stderr.decode("utf-8", "replace")
    if proc.returncode:
        raise RuntimeError(f"Tela render 失败 ({proc.returncode}): {log[-4000:]}")
    metrics = {}
    for key, value, unit in re.findall(r"(\w+)\s*[=:]\s*(\d+(?:\.\d+)?)(?:[ \t]*(ms|s)\b)?", log):
        name = key if key in METRICS else key + "_ms"
        if name in METRICS:
            metrics[name] = float(value) * (1000 if unit == "s" else 1)
    return metrics


def build_render_payload(spec, *, refs=None, first_frame=..., last_frame=..., is_remote=False):
    spec = effective_video_spec(spec)
    fields = ("prompt", "prompt_neg", "refs", "first_frame", "last_frame", "width", "height",
              "frames", "seed", "cfg", "sampler", "steps", "audio", "ref_cache", "vram_budget",
              "crf", "pix_fmt")
    payload = {k: spec[k] for k in fields if spec.get(k) is not None}
    if spec.get("knots"):
        payload.pop("steps", None)
    payload["vram_budget"] = (spec.get("vram_budget") or "auto") if is_remote else _resolve_vram_budget(spec)
    # Tela accepts engine-level overrides through its options array.
    flags = _options(spec, ENGINE_OPTIONS + FRAME_OPTIONS)
    options = [f"{key[2:]}={value}" for key, value in zip(flags[::2], flags[1::2])]
    options.extend("quant=" + value for value in spec["quant"])
    options.extend("lora=" + value for value in ["none", *spec["loras"]])
    payload["options"] = options
    if is_remote:
        payload.update({k: spec[k] for k in ("metadata", "upscaler") if spec.get(k)})
    if refs is not None:
        payload["refs"] = refs
    for key, value in (("first_frame", first_frame), ("last_frame", last_frame)):
        if value is not ...:
            payload[key] = value
    return payload


def _record_output_geometry(receipt, spec, path):
    if spec.get("mode") not in ("upscale", "extend", "dub"):
        return
    # Input-driven modes preserve source properties. Preset dimensions are not the output.
    receipt.update(resolution=None, fps=None, frames=None)
    try:
        raw = subprocess.check_output(
            ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
             "stream=width,height,avg_frame_rate,nb_frames", "-of", "json", str(path)],
            stderr=subprocess.DEVNULL, timeout=10)
        video = json.loads(raw)["streams"][0]
        receipt["resolution"] = f"{video['width']}x{video['height']}"
        receipt["fps"] = float(Fraction(video["avg_frame_rate"]))
        receipt["frames"] = int(video["nb_frames"])
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, IndexError, ZeroDivisionError):
        pass


def _save_replay(spec, output, directory, *, remote_job=False):
    """Rebuild --from JSON with local media paths when serve only returns MP4."""
    if spec.get("metadata", "sidecar") != "sidecar":
        return
    if spec.get("input_media"):
        replay = dict(prompt="", refs=[spec["input_media"]], options=["upscaler=" + spec["upscaler"]])
    else:
        replay = build_render_payload(spec, is_remote=remote_job)
        replay.pop("metadata", None)
        for key in ("extend", "dub"):
            if spec.get(key):
                replay[key] = spec[key]
    temp = Path(directory, "replay.json")
    temp.write_text(json.dumps(replay, ensure_ascii=False, indent=2), encoding="utf8")
    temp.replace(output.with_suffix(".json"))


def execute(shot, cfg, progress_cb=None):
    if not tela_available(cfg):
        raise ValueError("本机 Tela 未启用或未配置")
    spec = effective_video_spec(shot["tela_spec"])
    mode = cfg.get("TELA_EXEC_MODE", "serve")
    root = Path(shot["output_dir"])
    root.mkdir(parents=True, exist_ok=True)
    media = "image" if shot.get("media_type") == "image" else "video"
    out = root / (shot["shot_id"] + (".png" if media == "image" else ".mp4"))
    if mode == "serve" and (media == "image" or spec.get("metadata") == "embed" or
                            any(spec.get(k) for k in ("input_media", "extend", "dub", "upscaler"))):
        mode = "cli"
    progress = Progress(progress_cb)
    progress.emit("rendering", 0, label="Tela 正在执行")
    with tempfile.TemporaryDirectory(dir=root, prefix=".t") as directory:
        staged = Path(directory, "out" + out.suffix)
        if mode == "cli":
            with _MANAGER.lock:
                _MANAGER.stop_managed()
                metrics = run_cli(spec, cfg, staged)
        elif mode == "serve":
            url = cfg["LOCAL_TELA_URL"]
            with _MANAGER.lock:
                cold = _MANAGER.ensure(url, spec, cfg)
                payload = build_render_payload(spec)
                result = video_job(url, payload, staged,
                                   lambda stage, pct: progress.emit(stage, pct, label=stage),
                                   cfg.get("job_timeout", 7200), cfg.get("poll_interval", 1))
                metrics = {k: result[k] for k in METRICS if k in result}
                if cold is not None:
                    metrics["serve_cold_start_ms"] = cold
        else:
            raise ValueError("TELA_EXEC_MODE 仅支持 serve 或 cli")
        if not staged.is_file() or not staged.stat().st_size:
            raise RuntimeError("Tela 未生成输出文件")
        staged.replace(out)
        if spec.get("metadata", "sidecar") == "sidecar":
            native = next((p for p in (staged.with_suffix(".json"), Path(str(staged) + ".json")) if p.exists()), None)
            if native:
                native.replace(out.with_suffix(".json"))
            else:
                _save_replay(spec, out, directory)
        receipt = {k: shot[k] for k in ("shot_id", "project_id", "profile", "compile_hash", "frames",
                                        "fps", "seed", "input_files", "prompt_zh")}
        path = root / (shot["shot_id"] + "_receipt.json")
        receipt.update(resolution=f"{shot['width']}x{shot['height']}", backend="tela", exec_mode=mode,
                       actual_checkpoint=spec["checkpoint"], actual_quant=spec["quant"], variant_adapted=False,
                       endpoint_slot="local:tela", is_local=True, finished_at=now_iso(), tela_metrics=metrics,
                       tela_spec_summary={k: v for k, v in spec.items() if k not in ("prompt", "prompt_neg")},
                       receipt_path=str(path))
        _record_output_geometry(receipt, spec, out)
        receipt[media + "_path"] = str(out)
        receipt["all_" + media + "s"] = [str(out)]
        tmp = Path(directory, "r.json")
        tmp.write_text(json.dumps(receipt, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(path)
    return receipt



def upload_remote(cfg, base_url, source_path):
    source = Path(source_path)
    boundary = uuid.uuid4().hex
    filename = re.sub(r'["\r\n]', "_", source.name)
    prefix = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\n'
              'Content-Type: application/octet-stream\r\n\r\n').encode()
    ending = f"\r\n--{boundary}--\r\n".encode()
    with source.open("rb") as stream:
        def chunks():
            yield prefix
            while chunk := stream.read(1024 * 1024):
                yield chunk
            yield ending

        with remote.request(cfg, base_url, "POST", "/tela/upload", chunks(),
                            f"multipart/form-data; boundary={boundary}",
                            length=len(prefix) + os.fstat(stream.fileno()).st_size + len(ending)) as response:
            return json.load(response)["asset_id"]


def submit_remote(shot, cfg, persist, progress_cb=None, *, target_slot, target_url):
    status, health = _comfy_get_json(target_url, "/tela/health", cfg, timeout=4)
    if (status != 200 or not isinstance(health, dict)
            or health.get("ok") is not True or health.get("available") is not True):
        raise remote.BeforeSubmission("云端实例未安装或未就绪 Tela 网关")
    spec = shot["tela_spec"]
    progress = Progress(progress_cb)
    progress.emit("uploading", 4)
    try:
        frames = {key: upload_remote(cfg, target_url, spec[key]) if spec.get(key) else None
                  for key in ("first_frame", "last_frame")}
        special = {key: upload_remote(cfg, target_url, spec[key])
                   for key in ("input_media", "extend", "dub") if spec.get(key)}
        refs = []
        for raw in spec.get("refs", []):
            suffix = re.search(r":([^:\\/]*)$", raw)
            source = raw[:suffix.start()] if suffix else raw
            refs.append(upload_remote(cfg, target_url, source) + (suffix.group() if suffix else ""))
    except (FileNotFoundError, PermissionError):
        raise
    except remote.HTTPFailure as exc:
        if exc.status < 500:
            raise
        raise remote.BeforeSubmission(str(exc)) from exc
    except remote.NETWORK_ERRORS as exc:
        raise remote.BeforeSubmission("上传素材失败") from exc

    payload = build_render_payload(spec, refs=refs, is_remote=True, **frames)
    payload.update(special)
    payload["media_type"] = shot.get("media_type", "video")
    body = json.dumps(payload, ensure_ascii=False).encode()
    binding = dict(backend="tela", endpoint_slot=target_slot, is_local=False, base_url=target_url,
                   progress_started=progress.started)
    progress.emit("submitting", 15)
    try:
        with remote.request(cfg, target_url, "POST", "/tela/jobs", body, "application/json",
                            before_send=lambda: persist(dict(binding, phase="submitting"))) as response:
            job_id = json.load(response)["job_id"]
            if not isinstance(job_id, str) or not job_id:
                raise ValueError("缺少 Tela 任务 ID")
    except remote.BeforeSubmission:
        raise
    except remote.HTTPFailure as exc:
        if exc.status < 500:
            raise
        raise remote.SubmissionUncertain() from exc
    except remote.UNCERTAIN_ERRORS as exc:
        raise remote.SubmissionUncertain() from exc
    binding.update(tela_job_id=job_id, phase="submitted")
    persist(binding)
    return binding


def collect_remote(shot, cfg, binding, progress_cb=None):
    progress = Progress(progress_cb, binding.get("progress_started"))
    route = "/tela/jobs/" + quote(binding["tela_job_id"], safe="")
    deadline = time.monotonic() + cfg.get("job_timeout", 7200)
    interval = cfg.get("poll_interval", 3)

    def read(path, reader):
        while time.monotonic() < deadline:
            try:
                with remote.request(cfg, binding["base_url"], "GET", path) as response:
                    return reader(response)
            except remote.HTTPFailure as exc:
                if exc.status < 500 and exc.status != 429:
                    raise
            except remote.NETWORK_ERRORS:
                pass
            progress.tick()
            time.sleep(interval)
        raise TimeoutError(f"Tela 任务读取超时 {binding['tela_job_id']}")

    stages = {"queued": (18, "排队中"), "preparing": (22, "准备中"), "switching_vram": (22, "切换显存"),
              "starting_tela": (22, "启动 Tela"), "rendering": (35, "渲染中")}
    while True:
        state = read(route, json.load)
        status = state["status"]
        if status == "error":
            raise RuntimeError(state.get("error") or state.get("message") or "Tela 渲染失败")
        if status == "done":
            break
        stage = state.get("stage")
        if isinstance(state.get("progress"), (float, int)):
            stage = stage or status
            percent, label = state["progress"], stage
            progress = Progress(progress_cb, progress.started)  # Native progress starts at zero.
        else:
            stage = stage if stage in stages else status
            percent, label = stages.get(stage, (35, "渲染中"))
        progress.emit(stage, percent, label=label, message=state.get("message"), queue_position=state.get("queue_position"))
        time.sleep(interval)

    progress.emit("downloading", 93)
    root = Path(shot["output_dir"])
    root.mkdir(parents=True, exist_ok=True)
    media = shot.get("media_type", "video")
    dest = root / (shot["shot_id"] + (".png" if media == "image" else ".mp4"))
    with tempfile.TemporaryDirectory(dir=root) as directory:
        part = Path(directory, "output.part")

        def download(response):
            expected = response.length
            with part.open("wb") as stream:
                while chunk := response.read(1024 * 1024):
                    stream.write(chunk)
                    progress.tick()
            if expected is None or not expected or part.stat().st_size != expected:
                raise http.client.IncompleteRead(b"")

        read(route + "/output", download)
        part.replace(dest)
        effective = dict(shot["tela_spec"])
        if state.get("resolved_checkpoint"):
            effective["checkpoint"] = state["resolved_checkpoint"]
        if state.get("resolved_quant") is not None:
            effective["quant"] = state["resolved_quant"]
        _save_replay(effective, dest, directory, remote_job=True)
        path = root / (shot["shot_id"] + "_receipt.json")
        receipt = {key: shot[key] for key in ("shot_id", "project_id", "profile", "compile_hash", "frames",
                                              "fps", "seed", "input_files", "prompt_zh")}
        receipt.update(exec_mode="remote_gateway", backend="tela", endpoint_slot=binding["endpoint_slot"],
                       tela_job_id=binding["tela_job_id"], is_local=False, finished_at=now_iso(),
                       resolution=f"{shot['width']}x{shot['height']}", media_type=media,
                       actual_checkpoint=state.get("resolved_checkpoint"), actual_quant=state.get("resolved_quant"),
                       variant_adapted=state.get("variant_adapted"), tela_metrics=state.get("metrics"), receipt_path=str(path),
                       tela_spec_summary={k: v for k, v in shot["tela_spec"].items() if k not in ("prompt", "prompt_neg")})
        _record_output_geometry(receipt, effective, dest)
        receipt[media + "_path"] = str(dest)
        receipt["all_" + media + "s"] = [str(dest)]
        part.write_text(json.dumps(receipt, ensure_ascii=False, indent=2), encoding="utf-8")
        part.replace(path)
    progress.emit("done", 100)
    return receipt
