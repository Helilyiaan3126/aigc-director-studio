"""Submit once, then collect media from the ComfyUI endpoint that accepted the graph."""
import copy
import http.client
import json
import mimetypes
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import quote, urlencode, urlsplit

from comfy_progress import ExecutionProgress, Progress, auth_headers, listen
from review_store import now_iso


class BeforeSubmission(ConnectionError):
    """Safe to try the backup before sending a prompt."""


class SubmissionUncertain(RuntimeError):
    def __init__(self):
        super().__init__("提交结果待确认。请在原端点核对任务记录，自动重提已停止，以免重复计费。")


class HTTPFailure(RuntimeError):
    def __init__(self, status):
        super().__init__(f"远端返回 HTTP {status}")
        self.status = status


NETWORK_ERRORS = (OSError, http.client.HTTPException)
UNCERTAIN_ERRORS = NETWORK_ERRORS + (ValueError, KeyError, TypeError)


@contextmanager
def request(cfg, base, method, route, body=None, content_type=None, *, length=None, before_send=None):
    parts = urlsplit(base)
    if parts.scheme not in ("https", "http") or not parts.hostname or parts.username is not None or parts.query or parts.fragment:
        raise ValueError("远端地址须为 HTTP(S) 地址，可包含反代路径前缀")
    cls = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
    conn = cls(parts.hostname, parts.port, timeout=cfg.get("request_timeout", 60))
    headers = auth_headers(cfg)
    if content_type:
        headers["Content-Type"] = content_type
    if length is not None:
        headers["Content-Length"] = str(length)
    try:
        try:
            conn.connect()
        except NETWORK_ERRORS as exc:
            raise BeforeSubmission("连接远端失败") from exc
        if before_send:
            before_send()
        conn.request(method, parts.path.rstrip("/") + route, body=body, headers=headers)
        with conn.getresponse() as response:
            if not 200 <= response.status < 300:
                raise HTTPFailure(response.status)
            yield response
    finally:
        conn.close()


def upload(cfg, base, folder, source):
    boundary = uuid.uuid4().hex
    filename = source.name.replace('"', "_").replace("\r", "_").replace("\n", "_")
    mime = mimetypes.guess_type(filename)[0] or "application/octet-stream"
    prefix = (
        f'--{boundary}\r\nContent-Disposition: form-data; name="subfolder"\r\n\r\n{folder}\r\n'
        f'--{boundary}\r\nContent-Disposition: form-data; name="image"; filename="{filename}"\r\n'
        f'Content-Type: {mime}\r\n\r\n'
    )
    prefix = prefix.encode("utf-8")
    ending = f"\r\n--{boundary}--\r\n".encode()
    length = len(prefix) + source.stat().st_size + len(ending)
    with source.open("rb") as stream:
        def chunks():
            yield prefix
            while chunk := stream.read(1024 * 1024):
                yield chunk
            yield ending

        with request(cfg, base, "POST", "/upload/image", chunks(),
                     f"multipart/form-data; boundary={boundary}", length=length) as response:
            result = json.loads(response.read().decode("utf-8"))
    return "/".join(filter(None, (result["subfolder"], result["name"])))


def submit(shot, cfg, persist, progress_cb=None, *, target_slot=None, target_url=None, is_local=False, free_before_submit=False):
    progress = Progress(progress_cb)
    if is_local:
        cfg = dict(cfg, REMOTE_COMFY_TOKEN="")
    if is_local and free_before_submit:
        try:
            with request(cfg, target_url, "POST", "/free", b'{"unload_models":true,"free_memory":true}', "application/json"):
                pass
        except (HTTPFailure, *NETWORK_ERRORS):
            pass
    last_error = None
    slots = ("primary", "backup") if target_slot is None and target_url is None else (target_slot or "primary",)
    for slot in slots:
        base = target_url or cfg.get(f"REMOTE_COMFY_{slot.upper()}_URL")
        if not base:
            continue
        folder = f"aigc_job_{int(time.time())}_{uuid.uuid4().hex[:8]}"
        binding = dict(endpoint_slot=slot, is_local=is_local, base_url=base, upload_subfolder=folder, prompt_id=None,
                       client_id=uuid.uuid4().hex, progress_started=progress.started)
        if is_local and shot.get("tiled_vae"):
            binding["tiled_vae"] = True
        graph = copy.deepcopy(shot["graph"])
        try:
            count = len(shot["input_files"])
            for index, asset in enumerate(shot["input_files"]):
                progress.emit("uploading", 4 + 10 * index // count, message=f"上传素材 {index + 1}/{count}")
                inputs = graph[asset["node_id"]]["inputs"]
                field = "image" if "image" in inputs else "file"
                inputs[field] = upload(cfg, base, folder, Path(asset["source_path"]))
        except HTTPFailure as exc:
            if exc.status < 500:
                raise
            last_error = exc
            continue
        except NETWORK_ERRORS as exc:
            if isinstance(exc, FileNotFoundError):
                raise
            last_error = exc
            continue
        progress.emit("submitting", 15)
        body = json.dumps({"prompt": graph, "client_id": binding["client_id"]}, ensure_ascii=False).encode("utf-8")
        try:
            with request(cfg, base, "POST", "/prompt", body, "application/json",
                         before_send=lambda: persist(dict(binding, phase="submitting"))) as response:
                result = json.loads(response.read().decode("utf-8"))
                prompt_id = result["prompt_id"]
                if not isinstance(prompt_id, str) or not prompt_id:
                    raise ValueError("缺少 prompt_id")
        except BeforeSubmission as exc:
            last_error = exc
            continue
        except HTTPFailure as exc:
            if exc.status >= 500:
                # A gateway error can hide an already accepted prompt.
                raise SubmissionUncertain() from exc
            raise
        except UNCERTAIN_ERRORS as exc:
            raise SubmissionUncertain() from exc
        binding.update(prompt_id=prompt_id, phase="submitted")
        persist(binding)
        return binding
    raise BeforeSubmission(str(last_error or "请配置远端主槽或备槽地址"))


def _queue_progress(cfg, base, prompt_id, progress):
    try:
        with request(dict(cfg, request_timeout=1), base, "GET", "/queue") as response:
            queue = json.load(response)
        with progress.lock:
            if progress.state.get("stage") != "queued":
                return
            if any(row[1] == prompt_id for row in queue.get("queue_running", [])):
                progress.emit("running", 20)
            else:
                for position, row in enumerate(queue.get("queue_pending", []), 1):
                    if row[1] == prompt_id:
                        progress.emit("queued", 18, queue_position=position, message=f"队列第 {position} 位")
                        break
    except (HTTPFailure, *NETWORK_ERRORS, ValueError, TypeError, IndexError, KeyError, AttributeError):
        pass


def collect(shot, cfg, binding, progress_cb=None):
    if binding.get("is_local"):
        cfg = dict(cfg, REMOTE_COMFY_TOKEN="")
    base = binding["base_url"]
    prompt_id = binding["prompt_id"]
    deadline = time.monotonic() + cfg.get("job_timeout", 7200)
    interval = cfg.get("poll_interval", 3)
    progress = Progress(progress_cb, binding.get("progress_started"))
    observer = ExecutionProgress(progress, shot.get("graph", {}), prompt_id)
    if progress_cb:
        interval = min(1, interval)
        progress.emit("queued", 18, message="已提交，等待执行状态")

    def retry_read(route, reader):
        while time.monotonic() < deadline:
            try:
                with request(cfg, base, "GET", route) as response:
                    return reader(response)
            except HTTPFailure as exc:
                if exc.status < 500 and exc.status != 429:
                    raise
            except NETWORK_ERRORS:
                pass
            progress.tick()
            time.sleep(interval)
        raise TimeoutError(f"原端点读取超时，任务 {prompt_id}")

    route = "/history/" + quote(prompt_id, safe="")
    next_queue = 0
    with listen(cfg, binding, observer, bool(progress_cb)):
        while True:
            history = retry_read(route, lambda r: json.load(r))
            entry = history.get(prompt_id, {})
            status = entry.get("status", {})
            if status.get("status_str") == "error":
                raise RuntimeError(f"远端执行失败，任务 {prompt_id}")
            if status.get("completed") or status.get("status_str") == "success":
                break
            if progress_cb and not observer.has_steps and time.monotonic() >= next_queue:
                _queue_progress(cfg, base, prompt_id, progress)
                next_queue = time.monotonic() + 1
            progress.tick()
            time.sleep(interval)
    image = shot["media_type"] == "image"
    extensions = (".png", ".jpg", ".jpeg", ".webp") if image else (".mp4", ".webm", ".mov", ".mkv")
    outputs = entry.get("outputs", {})
    # ComfyUI may report the RelayVSR branch before the original video.
    ordered_nodes = sorted(outputs, key=lambda key: key.startswith("relay_"))
    media = [item for node_id in ordered_nodes
             for key in ("images", "videos", "gifs") for item in outputs[node_id].get(key, [])
             if item.get("filename", "").lower().endswith(extensions)]
    media = [item for item in media if item.get("type", "output") == "output"] or media
    if not media:
        raise RuntimeError(f"任务 {prompt_id} 完成，历史记录中缺少成品")
    out = Path(shot["output_dir"])
    out.mkdir(parents=True, exist_ok=True)
    paths = []
    for index, item in enumerate(media):
        progress.emit("downloading", 93 + 6 * index // len(media), message=f"下载成品 {index + 1}/{len(media)}")
        ext = Path(item["filename"]).suffix.lower()
        suffix = f"_{index}" if index else ""
        dest = out / (shot["shot_id"] + suffix + (".png" if image else ext))
        tmp = out / (uuid.uuid4().hex + ".part")

        def download(response):
            expected = response.length
            with tmp.open("wb") as target:
                while chunk := response.read(1024 * 1024):
                    target.write(chunk)
                    progress.tick()
            if expected is not None and tmp.stat().st_size != expected:
                raise http.client.IncompleteRead(b"")

        try:
            query = {key: item.get(key, default) for key, default in (("filename", ""), ("type", "output"), ("subfolder", ""))}
            retry_read("/view?" + urlencode(query), download)
            if image and ext != ".png":
                from PIL import Image
                with Image.open(tmp) as decoded:
                    decoded.convert("RGBA").save(tmp.with_suffix(".png"), format="PNG")
                tmp.with_suffix(".png").replace(dest)
            else:
                tmp.replace(dest)
        finally:
            tmp.unlink(missing_ok=True)
            tmp.with_suffix(".png").unlink(missing_ok=True)
        paths.append(str(dest))
    receipt = {k: shot[k] for k in ("shot_id", "project_id", "profile", "compile_hash", "frames", "fps", "seed", "input_files", "prompt_zh")}
    backend = "local" if binding.get("is_local") else "remote_http"
    receipt.update(binding, resolution=f"{shot['width']}x{shot['height']}", backend=backend, finished_at=now_iso())
    if image:
        receipt.update(media_type="image", image_path=paths[0], all_images=paths)
    else:
        receipt.update(video_path=paths[0], all_videos=paths)
    receipt_path = out / (shot["shot_id"] + "_receipt.json")
    receipt_path.write_text(json.dumps(receipt, ensure_ascii=False, indent=2), encoding="utf-8")
    receipt["receipt_path"] = str(receipt_path)
    progress.emit("done", 100)
    return receipt

