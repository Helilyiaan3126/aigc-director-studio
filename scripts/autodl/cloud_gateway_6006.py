#!/usr/bin/env python3
"""Single-port ComfyUI proxy and serial Tela render service."""
import argparse
import contextlib
import hmac
import http.client
import json
import mmap
import os
import re
import select
import shutil
import signal
import socket
import subprocess
import tempfile
import threading
import time
import uuid
from email import policy
from email.parser import BytesParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen

CHUNK = 1024 * 1024
CHECKPOINT_FALLBACKS = {
    "minimax-h3-ref2va-int4.safetensors": "minimax_h3_ref2va_pruned_int8_convrot.safetensors",
    "minimax-h3-fl2va-int4.safetensors": "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
}
GROUPS = ("diffusion_models", "text_encoders", "vae", "loras", "upscale_models")
EXT = set(".png .jpg .jpeg .webp .bmp .mp4 .mov .mkv .webm .wav .mp3 .flac".split())
FIELDS = set("prompt prompt_neg refs first_frame last_frame width height frames seed cfg sampler steps audio ref_cache vram_budget crf pix_fmt options media_type input_media extend dub upscaler metadata".split())
HOP = set("connection keep-alive proxy-authenticate proxy-authorization te trailer transfer-encoding upgrade proxy-connection".split())


def video_quant(quant, models=None, preference=None):
    locked = {"vae-video-enc": "fp16", "vae-video-dec": "fp16",
              "attn-dense": "fp8", "attn-sparse": "fp8"}
    result = []
    for item in quant:
        key = item.partition("=")[0].strip().lower().replace("_", "-")
        if key in locked:
            result.append(f"{key}={locked[key]}")
        elif key not in ("vae-video", "attn"):
            result.append(item)
    for key, value in locked.items():
        if f"{key}={value}" not in result:
            result.append(f"{key}={value}")
    return result


NATIVE_SAMPLING = dict(steps=20, sampler="res_multistep", shift="9/3", ref_cache="dna", knots=None)


def video_shift(shift, loras):
    if any(re.search(r"pika|pdd", v, re.I) for v in loras):
        return "12/3"
    if shift is None:
        return None
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+)?/3(?:\.0+)?", str(shift)):
        raise ValueError("Tela shift 必须采用 视频偏移/3 格式，音频偏移固定为 3")
    return shift


def normalize_pins(raw):
    if raw is None or raw == [] or (isinstance(raw, str) and not raw.strip()):
        return "", False
    items = raw if isinstance(raw, list) else str(raw).split(",")
    normalized = []
    corrected = False
    for index, value in enumerate(items, 1):
        token = str(value).strip().lower()
        if value is None or not re.fullmatch(r"none|f?[0-9]+", token):
            raise ValueError(f"pins 第 {index} 项无效，只允许 none 或非负整数帧号")
        corrected |= token.startswith("f")
        normalized.append(token.removeprefix("f"))
    return ",".join(normalized), corrected


def validate_tela_models(checkpoint, loras):
    name = str(checkpoint).lower()
    if "hybrid" in name and not name.endswith("-local.safetensors"):
        raise ValueError("Tela Hybrid 仅支持融合后的 *-local.safetensors 权重")
    if any("speed_slider" in value.lower() for value in loras):
        raise ValueError("Tela 禁用 H3_speed_slider 加速 LoRA")
    if sum(bool(re.search(r"pika|turbo|pdd|[0-9]+[_-]?step", v, re.I)) for v in loras) > 1:
        raise ValueError("Tela 最多挂载一个加速 LoRA")


def resolve_upscaler_arg(upscaler, models):
    if upscaler == "relayvsr" and models:
        vae_dir = Path(models).expanduser() / "vae"
        root_vae = vae_dir / "relayvsr_flash_vae_x2_fp32.safetensors"
        if not root_vae.is_file() and vae_dir.is_dir():
            nested = next(vae_dir.rglob("relayvsr_flash_vae_x2_fp32.safetensors"), None)
            if nested and nested.is_file():
                return f"relayvsr:vae={nested}"
    return upscaler


def resolve_extend_arg(extend_value):
    if not extend_value:
        return extend_value
    raw = str(extend_value)
    tail = raw.replace("\\", "/").rsplit("/", 1)[-1]
    return raw if ":" in tail else raw + ":39"


def video_job(base, payload, path, report, timeout=7200, interval=1):
    """Shared client. The cloud gateway must remain deployable as a single file."""
    endpoint = base.rstrip("/") + "/v1/videos"
    deadline = time.monotonic() + timeout

    def remaining():
        left = deadline - time.monotonic()
        if left <= 0:
            raise TimeoutError("Tela video job timed out")
        return left

    # /v1/videos resolves its model before parsing engine options; quant/lora/vram_budget are serve-startup only.
    payload = dict(payload)
    payload.pop("vram_budget", None)
    options = payload.get("options", [])
    for option in options:
        if option.startswith("checkpoint="):
            payload["model"] = option.split("=", 1)[1]
    payload["options"] = [v for v in options if not v.startswith(("checkpoint=", "quant=", "lora=", "vram-budget="))]
    request = Request(endpoint, json.dumps(payload).encode(), {"Content-Type": "application/json"})
    try:
        with urlopen(request, timeout=remaining()) as response:
            job = json.load(response)
    except HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")[-2000:]
        exc.close()
        raise RuntimeError(f"Tela /v1/videos HTTP {exc.code}: {detail}") from exc
    url = endpoint + "/" + quote(job["id"], safe="")

    def consume(state, event=""):
        status = event if event in ("completed", "failed") else state.get("status")
        if status == "failed":
            raise RuntimeError(str(state.get("error") or "Tela video failed"))
        if isinstance(state.get("progress"), (int, float)):
            report(state.get("stage") or status or "rendering", state["progress"])
        return status == "completed"

    try:
        done = consume(job)
        if not done:
            try:
                with urlopen(Request(url + "/events", headers={"Accept": "text/event-stream"}),
                             timeout=min(30, remaining())) as stream:
                    event, data = "", []
                    for line in stream:
                        remaining()
                        line = line.decode().rstrip("\r\n")
                        if line.startswith("event:"):
                            event = line[6:].strip()
                        elif line.startswith("data:"):
                            data.append(line[5:].strip())
                        elif not line:
                            if data or event in ("completed", "failed"):
                                job = json.loads("\n".join(data) or "{}")
                                if not isinstance(job, dict):
                                    break
                                done = consume(job, event)
                                if done:
                                    break
                            event, data = "", []
            except HTTPError as exc:
                exc.close()
            except (OSError, http.client.HTTPException, ValueError):
                pass  # Missing, malformed or interrupted stream. Poll the existing job.
        while not done:
            with urlopen(url, timeout=remaining()) as response:
                job = json.load(response)
            done = consume(job)
            if not done:
                time.sleep(min(interval, remaining()))
        with urlopen(url + "/content", timeout=remaining()) as response, path.open("wb") as output:
            expected = response.headers.get("Content-Length")
            while chunk := response.read(CHUNK):
                remaining()
                output.write(chunk)
            if not output.tell() or (expected and output.tell() != int(expected)):
                raise http.client.IncompleteRead(b"")
        return job
    finally:
        with contextlib.suppress(OSError, http.client.HTTPException):
            with urlopen(Request(url, method="DELETE"), timeout=5):
                pass


def arguments(argv=None):
    p = argparse.ArgumentParser()
    defaults = dict(listen="0.0.0.0:6006", comfy_url="http://127.0.0.1:8188",
                    tela_url="http://127.0.0.1:8765", tela_bin=shutil.which("tela") or "/usr/local/bin/tela",
                    tela_models=("~/ComfyUI/models" if not Path("~/.tela/models").expanduser().exists()
                                 and Path("~/ComfyUI/models").expanduser().is_dir() else "~/.tela/models"), work_dir="/root/autodl-tmp/tela-work", ttl_sec=3600,
                    max_upload_mb=128, drain_timeout=600)
    for key, default in defaults.items():
        p.add_argument("--" + key.replace("_", "-"), type=type(default),
                       default=os.getenv("GATEWAY_" + key.upper(), default))
    p.add_argument("--auth-header", default=os.getenv("REMOTE_COMFY_AUTH_HEADER", "Authorization"))
    p.add_argument("--auth-token", default=os.getenv("GATEWAY_TOKEN") or os.getenv("REMOTE_COMFY_TOKEN"))
    return p.parse_args(argv)


def api(url, path, body=None, timeout=5):
    req = Request(url.rstrip("/") + path, data=None if body is None else json.dumps(body).encode(),
                  headers={"Content-Type": "application/json"})
    try:
        with urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read() or b"{}")
    except HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"HTTP {exc.code} {path}: {detail[-1500:]}" if detail else str(exc)) from exc


def optional(url, path, body=None):
    try:
        return api(url, path, body)
    except (OSError, ValueError, http.client.HTTPException):
        return None


def safe_name(name):
    if not name or re.search(r'[/\\:\x00-\x1f<>|"?*]', name) or ".." in name or Path(name).suffix.lower() not in EXT:
        raise ValueError("invalid media filename")
    return name


class Gateway:
    def __init__(self, cfg):
        self.cfg = cfg
        self.root = Path(cfg.work_dir).expanduser().resolve()
        self.uploads = self.root / "uploads"
        self.outputs = self.root / "outputs"
        for directory in (self.uploads, self.outputs):
            directory.mkdir(parents=True, exist_ok=True)
        self.models = Path(cfg.tela_models).expanduser()
        self.gpu_lock = threading.Lock()
        self.state = threading.Condition()
        self.jobs = {}
        self.pending = []
        self.running = self.active_backend = self.proc = self.signature = None
        self.closed = threading.Event()
        self.worker = threading.Thread(target=self.work, daemon=True)
        self.worker.start()
        threading.Thread(target=self.janitor, daemon=True).start()

    def stop_process(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()
        self.proc = self.signature = None

    def close(self):
        self.closed.set()
        with self.state:
            self.state.notify_all()
        self.stop_process()

    def cleanup(self):
        cutoff = time.time() - self.cfg.ttl_sec
        with self.state:
            protected = {p for j in self.jobs.values() if j["status"] in ("queued", "preparing", "rendering")
                         for p in j["assets"]}
            for root in (self.uploads, self.outputs):
                for directory in root.iterdir():
                    if directory.name in protected or directory.name == self.running:
                        continue
                    if directory.stat().st_mtime < cutoff:
                        shutil.rmtree(directory)
                        if root == self.outputs:
                            self.jobs.pop(directory.name, None)
            for jid, job in list(self.jobs.items()):
                if job.get("finished", float("inf")) < cutoff:
                    del self.jobs[jid]

    def janitor(self):
        while not self.closed.wait(max(1, min(60, self.cfg.ttl_sec))):
            self.cleanup()

    def submit(self, request):
        if not isinstance(request, dict):
            raise ValueError("invalid request")
        if not request.get("input_media") and (not isinstance(request.get("prompt"), str)
                                                or not request["prompt"].strip()):
            raise ValueError("prompt required")
        if request.get("upscaler") not in (None, "relayvsr", "seedvr2-7b"):
            raise ValueError("invalid upscaler")
        if request.get("metadata", "sidecar") not in ("sidecar", "embed", "none"):
            raise ValueError("invalid metadata")
        if request.get("input_media") and not request.get("upscaler"):
            raise ValueError("upscaler required")
        if sum(bool(request.get(k)) for k in ("input_media", "extend", "dub")) > 1:
            raise ValueError("expected a single input video")
        payload = {k: v for k, v in request.items() if k in FIELDS and v is not None}
        media = payload.pop("media_type", "video")
        if media not in ("image", "video"):
            raise ValueError("invalid media type")
        if media == "video" and not payload.get("upscaler"):
            payload["cfg"] = 1.0
        assets = set()

        def resolve(raw):
            parts = raw.split("/")
            if len(parts) != 2 or not re.fullmatch("[a-f0-9]{32}", parts[0]):
                raise ValueError("invalid asset id")
            path = (self.uploads / parts[0] / safe_name(parts[1])).resolve()
            if not path.is_relative_to(self.uploads) or not path.is_file():
                raise ValueError("missing asset")
            assets.add(parts[0])
            return str(path)

        with self.state:
            for key in ("first_frame", "last_frame", "audio", "input_media", "extend", "dub"):
                if payload.get(key) and (key != "audio" or payload[key] not in ("generate", "forced", "none")):
                    payload[key] = resolve(payload[key])
                    if key in ("input_media", "extend", "dub") and Path(payload[key]).suffix.lower() not in (
                            ".mp4", ".mov", ".mkv", ".webm"):
                        raise ValueError("invalid input video")
            refs = []
            if not isinstance(payload.get("refs", []), list):
                raise ValueError("invalid refs")
            for raw in payload.get("refs", []):
                asset, sep, size = raw.partition(":")
                if sep and (size.lower() == "original" or not re.fullmatch(r"[a-zA-Z0-9_.x-]+", size)):
                    raise ValueError("invalid reference size")
                refs.append(resolve(asset) + sep + size)
            payload["refs"] = refs
            opts = payload.get("options", [])
            if not isinstance(opts, list) or any(not isinstance(x, str) or "=" not in x for x in opts):
                raise ValueError("expected key=value options")
            allowed = set(("checkpoint quant lora preload-codecs shift knots guidance slg spark spark-topk "
                           "spark-warmup step-cache step-cache-thresh ref-tokens ref-vlm-drop pins keyframe-until "
                           "window-frames window-overlap window-blend window-rope qkv-chunk ram-budget").split())
            for option in opts:
                key, _, value = option.partition("=")
                if key.replace("_", "-") not in allowed:
                    raise ValueError("unknown render option")
                if key in ("checkpoint", "lora") and ("/" in value or "\\" in value or ".." in value):
                    raise ValueError("expected a model filename")
            if media == "video" and not payload.get("upscaler"):
                # Older clients can still submit Pika defaults alongside pins.
                pins = [normalize_pins(opt[5:])[0] for opt in opts if opt.startswith("pins=")]
                if len(pins) > 1:
                    raise ValueError("pins 只能指定一次")
                opts = [opt for opt in opts if not opt.startswith("pins=")]
                if pins and pins[0]:
                    images = sum(Path(ref).suffix.lower() not in (".mp4", ".mov", ".mkv", ".webm") for ref in refs)
                    if len(pins[0].split(",")) != images:
                        raise ValueError("pins 只按参考图数量填位，不计首尾帧和视频")
                    opts = [v for v in opts if not v.startswith(("lora=", "shift=", "knots="))]
                    opts.extend(("lora=none", "shift=" + NATIVE_SAMPLING["shift"], "pins=" + pins[0]))
                    payload.update({k: NATIVE_SAMPLING[k] for k in ("steps", "sampler", "ref_cache")})
                loras = [v[5:] for v in opts if v.startswith("lora=")]
                models = [v[11:] for v in opts if v.startswith("checkpoint=")]
                shifts = [v[6:] for v in opts if v.startswith("shift=")]
                if len(models) > 1 or len(shifts) > 1:
                    raise ValueError("checkpoint 和 shift 各只能指定一次")
                validate_tela_models(models[0] if models else "", loras)
                shift = video_shift(shifts[0] if shifts else None, loras)
                if shifts:
                    opts[opts.index("shift=" + shifts[0])] = "shift=" + shift
                elif shift:
                    opts.append("shift=" + shift)
                payload["options"] = opts
            jid = uuid.uuid4().hex
            path = self.outputs / jid / ("out.png" if media == "image" else "out.mp4")
            payload["out"] = str(path)
            self.jobs[jid] = dict(payload=payload, assets=assets, created=time.time(), status="queued",
                                  metrics={}, error=None, output_filename=None, output_size=0,
                                  resolved_checkpoint=None, resolved_quant=[], variant_adapted=False)
            self.pending.append(jid)
            self.state.notify()
            return dict(ok=True, job_id=jid, status="queued", queue_position=len(self.pending))

    def snapshot(self, jid):
        with self.state:
            j = self.jobs[jid]
            return dict(ok=True, job_id=jid, stage=j.get("stage", j["status"]) if j["status"] == "rendering" else j["status"],
                        progress=j.get("progress"), message=j["error"] or j["status"],
                        elapsed_sec=j.get("finished", time.time()) - j["created"],
                        queue_position=self.pending.index(jid)+1 if jid in self.pending else 0,
                        **{k: j[k] for k in ("status", "metrics", "error", "output_filename", "output_size",
                                             "resolved_checkpoint", "resolved_quant", "variant_adapted")})

    def queue(self):
        data = optional(self.cfg.comfy_url, "/queue") or {}
        with self.state:
            for key, ids in (("queue_running", [self.running] if self.running else []),
                             ("queue_pending", self.pending)):
                data.setdefault(key, []).extend([i, "tela:"+jid, {}, {}, []] for i, jid in enumerate(ids))
            data["tela_active"] = bool(self.running or self.pending)
        return data

    def has_checkpoint(self, name):
        return ((self.models / "diffusion_models" / name).is_file()
                or any(path.is_file() for path in self.models.rglob(name)))

    def resolve_options(self, options, *, video=True):
        checkpoint = next((opt.removeprefix("checkpoint=") for opt in reversed(options)
                           if opt.startswith("checkpoint=")), None)
        if checkpoint and "hybrid" in checkpoint and checkpoint.endswith("-local.safetensors") and not self.has_checkpoint(checkpoint):
            raise RuntimeError(f"缺少 Hybrid 权重 {checkpoint}，请运行 merge_tela_hybrid.py 融合 FL2VA 和 Ref2VA")
        fallback = CHECKPOINT_FALLBACKS.get(checkpoint)

        adapted = bool(fallback and not self.has_checkpoint(checkpoint) and self.has_checkpoint(fallback))
        if adapted:
            substitutions = {"checkpoint=" + checkpoint: "checkpoint=" + fallback,
                             "quant=dit=w4a8": "quant=dit=int8"}
            options = [substitutions.get(opt, opt) for opt in options]
        original = [v[6:] for v in options if v.startswith("quant=")]
        quant = video_quant(original, self.models) if video else original
        if original != quant:
            options = [v for v in options if not v.startswith("quant=")] + ["quant=" + q for q in quant]
        return options, dict(resolved_checkpoint=fallback if adapted else checkpoint,
                             resolved_quant=quant, variant_adapted=adapted)

    def ensure(self, options):
        flags = []
        preload = "off"
        for option in options:
            k, _, v = option.partition("=")
            if k.replace("_", "-") in ("pins", "keyframe-until"):
                continue
            if k.replace("_", "-") == "preload-codecs":
                preload = v
            else:
                flags.extend(("--" + k.replace("_", "-"), v))
        flags.extend(("--preload-codecs", preload))
        if self.proc and (flags != self.signature or self.proc.poll() is not None):
            self.stop_process()
        health = optional(self.cfg.tela_url, "/health")
        if health is None and not self.proc:
            addr = urlsplit(self.cfg.tela_url).netloc
            env = dict(os.environ, TELA_OVERWRITE="1")
            self.proc = subprocess.Popen([self.cfg.tela_bin, "serve", "--allow-local-paths", "--models", str(self.models),
                                          *flags, "--listen", addr], env=env)
            self.signature = flags
        deadline = time.monotonic()+self.cfg.drain_timeout
        while health is None or not health.get("ready", True):
            if self.closed.wait(.2) or time.monotonic() >= deadline or (self.proc and self.proc.poll() is not None):
                raise RuntimeError("Tela startup failed")
            health = optional(self.cfg.tela_url, "/health")

    def render_cli(self, payload, path):
        self.stop_process()
        optional(self.cfg.tela_url, "/free", {})
        args = [self.cfg.tela_bin, "render", "--models", str(self.models), "--preview", "off",
                "--metadata", payload.get("metadata", "sidecar"), "-o", str(path)]
        if not payload.get("input_media"):
            for opt in payload["options"]:
                key, value = opt.split("=", 1)
                args.extend(("--" + key, value))
            for key in ("width", "height", "seed", "frames", "sampler", "cfg", "steps", "audio", "crf", "pix_fmt", "vram_budget",
                        "first_frame", "last_frame", "ref_cache"):
                if payload.get(key) is not None:
                    args.extend(("--" + key.replace("_", "-"), str(payload[key])))
            for ref in payload["refs"]:
                args.extend(("--ref", ref))
            for key in ("prompt", "prompt_neg"):
                if payload.get(key):
                    text = path.parent / (key + ".txt")
                    text.write_text(payload[key], encoding="utf8")
                    args.extend(("--" + key.replace("_", "-"), "@" + str(text)))
        for key in ("input_media", "upscaler", "extend", "dub"):
            value = payload.get(key)
            if value:
                if key == "upscaler":
                    value = resolve_upscaler_arg(value, self.models)
                elif key == "extend":
                    value = resolve_extend_arg(value)
                args.extend(("-i" if key == "input_media" else "--" + key, value))
        subprocess.run(args, check=True, timeout=7200, env=dict(os.environ, TELA_OVERWRITE="1", TELA_OFFLINE="1"))
        return {}

    def work(self):
        while True:
            with self.state:
                self.state.wait_for(lambda: self.pending or self.closed.is_set())
                if self.closed.is_set():
                    return
                self.running = jid = self.pending.pop(0)
                j = self.jobs[jid]
                j["status"] = "preparing"
            try:
                with self.gpu_lock:
                    deadline = time.monotonic()+self.cfg.drain_timeout
                    while True:
                        try:
                            queue = api(self.cfg.comfy_url, "/queue")
                        except URLError as exc:
                            if not isinstance(exc.reason, ConnectionRefusedError):
                                raise
                            queue = {}
                        if not (queue.get("queue_running") or queue.get("queue_pending")):
                            break
                        if self.closed.wait(.25) or time.monotonic() >= deadline:
                            raise RuntimeError("ComfyUI queue did not drain")
                    optional(self.cfg.comfy_url, "/free", {"unload_models": True, "free_memory": True})
                    payload = j["payload"]
                    path = Path(payload["out"])
                    options, provenance = self.resolve_options(payload.get("options", []),
                                                               video=path.suffix == ".mp4" and not payload.get("upscaler"))
                    with self.state:
                        payload["options"] = options
                        j.update(provenance)
                    self.active_backend = "tela"
                    path.parent.mkdir()
                    with self.state:
                        j["status"] = "rendering"
                    def report(stage, percent):
                        with self.state:
                            j.update(stage=stage, progress=percent)

                    special = any(payload.get(k) for k in ("input_media", "extend", "dub", "upscaler"))
                    if path.suffix == ".png" or payload.get("metadata") == "embed" or special:
                        result = self.render_cli(payload, path)
                    else:
                        self.ensure(options)
                        body = {k: v for k, v in payload.items() if k not in ("out", "metadata")}
                        part = path.with_suffix(".part")
                        result = video_job(self.cfg.tela_url, body, part, report)
                        part.replace(path)
                    size = path.stat().st_size
                    if not size:
                        raise ValueError("empty output")
                    os.utime(path.parent, None)
                    update = dict(status="done", output_filename=path.name, output_size=size,
                                  metrics=result.get("metrics", {k:v for k,v in result.items() if isinstance(v,(int,float))}))
            except Exception as exc:
                update = dict(status="error", error=str(exc))
            with self.state:
                j.update(update, finished=time.time())
                self.running = None

    def health(self):
        daemon = optional(self.cfg.tela_url, "/health")
        version = None
        try:
            version = subprocess.check_output([self.cfg.tela_bin, "--version"], text=True,
                                              stderr=subprocess.STDOUT, timeout=3).strip()
        except (OSError, subprocess.SubprocessError):
            pass
        gpu = free = total = None
        try:
            row = subprocess.check_output(["nvidia-smi", "--query-gpu=name,memory.free,memory.total",
                                           "--format=csv,noheader,nounits"], text=True, timeout=3).splitlines()[0]
            gpu, f, t = row.rsplit(",", 2)
            free, total = int(f), int(t)
        except (OSError, subprocess.SubprocessError, ValueError, IndexError):
            pass
        models = {k: sorted(p.relative_to(self.models/k).as_posix() for p in (self.models/k).rglob("*")
                            if p.is_file() and p.stat().st_size) for k in GROUPS}
        fallbacks = {name: fallback for name, fallback in CHECKPOINT_FALLBACKS.items()
                     if self.has_checkpoint(fallback)}
        ready = daemon is not None and daemon.get("ready", True)
        with self.state:
            return dict(ok=True, checkpoint_fallbacks=fallbacks, gateway_version="1", tela_bin_ready=version is not None, tela_bin_version=version,
                        tela_daemon_running=daemon is not None, tela_ready=ready, available=ready or version is not None,
                        active_backend=self.active_backend, busy=bool(self.running or self.pending),
                        running_job_id=self.running, queue_depth=len(self.pending), gpu=gpu, vram_free_mb=free,
                        vram_total_mb=total, models=models)


def multipart(file, content_type):
    header = BytesParser(policy=policy.default).parsebytes(("Content-Type: "+content_type+"\r\n\r\n").encode())
    boundary = header.get_boundary()
    if not boundary or not file.tell():
        raise ValueError("missing multipart boundary")
    marker = b"--" + boundary.encode()
    with mmap.mmap(file.fileno(), 0, access=mmap.ACCESS_READ) as buf:
        pos = 0
        while buf[pos:pos+len(marker)+2] == marker+b"\r\n":
            start = pos+len(marker)+2
            end = buf.find(b"\r\n\r\n", start, start+65536)
            if end < 0:
                break
            headers = BytesParser(policy=policy.default).parsebytes(buf[start:end])
            pos = end+4
            while True:
                pos = buf.find(b"\r\n"+marker, pos)
                if pos < 0:
                    raise ValueError("incomplete multipart")
                pos += 2
                if buf[pos+len(marker):pos+len(marker)+2] in (b"--", b"\r\n"):
                    break
            if headers.get_param("name", header="content-disposition") in ("file", "image"):
                disposition = next((v for k, v in headers.raw_items() if k.lower() == "content-disposition"), "")
                if "\\" in disposition:
                    raise ValueError("invalid media filename")
                return safe_name(headers.get_filename()), end+4, pos-2-(end+4)
    raise ValueError("missing file part")


class Handler(BaseHTTPRequestHandler):
    rbufsize = 0  # WebSocket frames after the upgrade must stay on the socket.

    def reply(self, code, obj):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def body(self):
        encoding = self.headers.get("Transfer-Encoding", "").lower()
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) > 1 or (encoding and (lengths or encoding != "chunked")):
            raise ValueError("invalid request framing")
        left = int(lengths[0]) if lengths else 0
        if left < 0:
            raise ValueError("negative length")
        while True:
            if encoding:
                line = self.rfile.readline(8192)
                if not re.fullmatch(rb"[0-9a-fA-F]+(?:;[^\r\n]*)?\r\n", line):
                    raise ValueError("invalid chunk")
                left = int(line.split(b";")[0].strip(), 16)
                if not left:
                    while True:
                        line = self.rfile.readline(8192)
                        if line == b"\r\n":
                            return
                        if not line.endswith(b"\r\n"):
                            raise ValueError("invalid trailers")
            while left:
                data = self.rfile.read(min(left, CHUNK))
                if not data:
                    raise ValueError("incomplete body")
                left -= len(data)
                yield data
            if not encoding:
                return
            if self.rfile.read(2) != b"\r\n":
                raise ValueError("invalid chunk ending")

    def upload(self):
        g = self.server.gateway
        limit = g.cfg.max_upload_mb * CHUNK
        kind = self.headers.get("Content-Type", "")
        multi = kind.lower().startswith("multipart/form-data")
        with tempfile.TemporaryFile(dir=g.root) as tmp:
            for data in self.body():
                if tmp.tell()+len(data) > limit + (65536 if multi else 0):
                    return self.reply(413, {"error":"upload too large"})
                tmp.write(data)
            tmp.flush()
            name, offset, size = (multipart(tmp, kind) if multi else
                                  (safe_name(self.headers.get("X-Filename")), 0, tmp.tell()))
            if size > limit:
                return self.reply(413, {"error":"upload too large"})
            uid = uuid.uuid4().hex
            tmp.seek(offset)
            path = g.uploads / uid / name
            path.parent.mkdir()
            with path.open("xb") as out:
                left = size
                while left:
                    data = tmp.read(min(CHUNK, left))
                    out.write(data)
                    left -= len(data)
        self.reply(200, dict(ok=True, asset_id=uid+"/"+name, size_bytes=size))

    def proxy(self):
        cfg = self.server.gateway.cfg
        parts = urlsplit(cfg.comfy_url)
        upgrade = self.headers.get("Upgrade","").lower() == "websocket"
        omit = HOP | {s.strip().lower() for s in self.headers.get("Connection","").split(",")} | {"host"}
        if cfg.auth_token:
            omit.add(cfg.auth_header.lower())
        headers = {k:v for k,v in self.headers.items() if k.lower() not in omit}
        conn = http.client.HTTPConnection(parts.hostname, parts.port, timeout=600)
        with contextlib.closing(conn):
            if upgrade:
                headers.update(Connection="Upgrade", Upgrade="websocket")
            body = self.body() if "Content-Length" in self.headers or "Transfer-Encoding" in self.headers else None
            conn.request(self.command, self.path, body, headers)
            sock = conn.sock
            # Unbuffered handshake parser preserves a frame accompanying the 101.
            if upgrade:
                class UpgradeResponse(http.client.HTTPResponse):
                    def __init__(self, sock, **kwargs):
                        super().__init__(sock, **kwargs)
                        self.fp.close()
                        self.fp = sock.makefile("rb", buffering=0)
                conn.response_class = UpgradeResponse
            with conn.getresponse() as resp:
                if upgrade and resp.status == 101:
                    self.wfile.write(f"HTTP/1.1 101 {resp.reason}\r\n".encode("latin-1"))
                else:
                    self.send_response_only(resp.status, resp.reason)
                skip = HOP | {x.strip().lower() for x in resp.getheader("Connection","").split(",")}
                has_length = False
                for k,v in resp.getheaders():
                    if k.lower() not in skip:
                        if k.lower() == "content-length":
                            has_length = True
                        self.send_header(k,v)
                if upgrade and resp.status == 101:
                    self.send_header("Connection","Upgrade")
                    self.send_header("Upgrade","websocket")
                    self.end_headers()
                    self.close_connection = True
                    while True:
                        for src in select.select([sock,self.connection],[],[])[0]:
                            data = src.recv(65536)
                            if not data:
                                return
                            (self.connection if src is sock else sock).sendall(data)
                if not has_length:
                    self.send_header("Connection", "close")
                    self.close_connection = True
                self.end_headers()
                while data := resp.read1(CHUNK):
                    self.wfile.write(data)

    def route(self):
        g = self.server.gateway
        cfg = g.cfg
        if cfg.auth_token:
            value = self.headers.get(cfg.auth_header, "")
            valid = hmac.compare_digest(value.encode(), cfg.auth_token.encode())
            if cfg.auth_header.lower() == "authorization":
                valid |= hmac.compare_digest(value.encode(), ("Bearer " + cfg.auth_token).encode())
            if not valid:
                return self.reply(401, {"error":"unauthorized"})
        path = urlsplit(self.path).path
        if self.command == "GET" and path == "/queue":
            return self.reply(200, g.queue())
        if self.command == "POST" and path == "/prompt":
            with g.gpu_lock:
                if g.active_backend == "tela" or optional(cfg.tela_url, "/health") is not None:
                    optional(cfg.tela_url, "/free", {})
                g.active_backend = "comfy"
                return self.proxy()
        if not path.startswith("/tela/"):
            return self.proxy()
        if self.command == "POST":
            if path == "/tela/upload":
                return self.upload()
            if path == "/tela/jobs":
                body = bytearray()
                for data in self.body():
                    body.extend(data)
                    if len(body) > CHUNK:
                        return self.reply(413, {"error":"request too large"})
                return self.reply(202, g.submit(json.loads(body)))
            if path == "/tela/free":
                with g.gpu_lock:
                    freed = optional(cfg.tela_url, "/free", {}) is not None
                    return self.reply(200, dict(ok=True, freed=freed))
        if self.command == "GET":
            if path == "/tela/health":
                return self.reply(200, g.health())
            match = re.fullmatch(r"/tela/jobs/([^/]+)(/output)?", path)
            if match:
                jid, output = match.groups()
                with g.state:
                    if jid not in g.jobs:
                        return self.reply(404, {"error":"unknown job"})
                    snap = g.snapshot(jid)
                    if not output:
                        return self.reply(200, snap)
                    if snap["status"] != "done":
                        return self.reply(409, {"error":snap["status"]})
                    file = (g.outputs/jid/snap["output_filename"]).open("rb")
                with file:
                    self.send_response(200)
                    self.send_header("Content-Type", "image/png" if file.name.endswith(".png") else "video/mp4")
                    self.send_header("Content-Length", str(snap["output_size"]))
                    self.end_headers()
                    return shutil.copyfileobj(file, self.wfile, CHUNK)
        self.reply(404, {"error":"unknown route"})

    def handle_method(self):
        try:
            self.route()
        except (ValueError, TypeError, AttributeError) as exc:
            self.reply(400, {"error":str(exc)})
        except (OSError, http.client.HTTPException) as exc:
            self.reply(502, {"error":str(exc)})

    do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = do_HEAD = handle_method


if __name__ == "__main__":
    config = arguments()
    host, port = config.listen.rsplit(":", 1)
    with ThreadingHTTPServer((host, int(port)), Handler) as server:
        server.gateway = Gateway(config)
        signal.signal(signal.SIGTERM, lambda *_: threading.Thread(target=server.shutdown).start())
        try:
            server.serve_forever()
        finally:
            server.gateway.close()
