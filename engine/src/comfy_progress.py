"""ComfyUI execution telemetry. History remains authoritative for completion."""
import base64
import hashlib
import http.client
import json
import os
import socket
import threading
import time
from contextlib import contextmanager
from urllib.parse import urlencode, urlsplit

LABELS = dict(waking_gpu="启动显卡", uploading="上传参考素材", submitting="提交任务", queued="排队中",
              running="执行中", sampling="采样生成中", decoding="VAE解码中", downloading="下载成品", done="已完成")


class Progress:
    def __init__(self, callback, started=None):
        self.callback = callback
        self.started = started if started is not None else time.time()
        self.state = {}
        self.last = 0
        self.lock = threading.RLock()

    def emit(self, stage, percent, *, label=None, message=None, throttle=False, **details):
        if not self.callback:
            return
        with self.lock:
            changed = stage != self.state.get("stage") or self.state.get("current_step") is None
            self.state = dict(stage=stage, label=label or LABELS[stage], message=message or label or LABELS[stage],
                              percent=max(percent, self.state.get("percent", 0)), current_step=None,
                              total_steps=None, node_type=None, queue_position=None)
            self.state.update(details)
            self.tick(force=not throttle or changed)

    def tick(self, force=False):
        with self.lock:
            now = time.monotonic()
            if self.callback and self.state and (force or now - self.last >= 0.95):
                self.last = now
                self.callback(dict(self.state, elapsed_sec=round(max(0, time.time() - self.started), 1)))


def auth_headers(cfg):
    token = cfg.get("REMOTE_COMFY_TOKEN")
    if not token:
        return {}
    key = cfg.get("REMOTE_COMFY_AUTH_HEADER") or "Authorization"
    return {key: f"Bearer {token}" if key.lower() == "authorization" else token}


def _exact(stream, count):
    data = stream.read(count)
    if len(data) != count:
        raise EOFError()
    return data


def messages(stream, send):
    """Read unmasked server frames and acknowledge pings with masked client pongs."""
    fragments = bytearray()
    current = None
    while True:
        flags, size = _exact(stream, 2)
        opcode = flags & 15
        final = bool(flags & 128)
        if flags & 112 or size & 128 or (opcode >= 8 and (not final or size > 125)):
            raise ValueError("invalid WebSocket frame")
        if size == 126:
            size = int.from_bytes(_exact(stream, 2), "big")
        elif size == 127:
            size = int.from_bytes(_exact(stream, 8), "big")
        if opcode == 8:
            return
        if opcode in (9, 10):
            data = _exact(stream, size)
            if opcode == 9:
                mask = os.urandom(4)
                send(bytes([138, 128 | size]) + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))
            continue
        if opcode in (1, 2) and current is None:
            current = opcode
        elif opcode != 0 or current is None:
            raise ValueError("invalid WebSocket continuation")
        if current == 1:
            if len(fragments) + size > 4 * 1024 * 1024:
                raise ValueError("oversized progress event")
            fragments.extend(_exact(stream, size))
        else:
            while size:
                size -= len(_exact(stream, min(size, 65536)))
        if final:
            if current == 1:
                event = json.loads(fragments)
                if isinstance(event, dict):
                    yield event
                fragments.clear()
            current = None


class ExecutionProgress:
    def __init__(self, progress, graph, prompt_id):
        self.progress = progress
        self.graph = graph
        self.prompt_id = prompt_id
        self.has_steps = False
        self.node = None

    def event(self, event):
        data = event.get("data", {})
        if data.get("prompt_id") != self.prompt_id:
            return
        kind = event.get("type")
        if kind == "progress_state":
            for node_id, state in data.get("nodes", {}).items():
                if state.get("state") == "running" and state.get("max", 0) > 1:
                    self.steps(node_id, state["value"], state["max"])
        elif kind == "progress":
            self.steps(data.get("node", self.node), data["value"], data["max"])
        elif kind == "execution_start":
            self.progress.emit("running", 20)
        elif kind == "executing" and data.get("node") is not None:
            self.node = data["node"]
            node_type = self.node_type(self.node)
            name = (node_type or "").lower()
            stage, label, percent = "running", LABELS["running"], 20
            if "sampl" in name:
                stage, label, percent = "sampling", LABELS["sampling"], 25
            elif "decode" in name:
                stage, label, percent = "decoding", LABELS["decoding"], 89
            elif "encode" in name or "conditioning" in name or "reference" in name or name == "loadimage":
                label = "编码提示词与参考图"
            elif "load" in name:
                label = "加载模型"
            elif "save" in name or "combine" in name or name == "createvideo":
                label, percent = "合成输出", 92
            self.progress.emit(stage, percent, label=label, node_type=node_type)

    def node_type(self, node):
        return self.graph.get(str(node), {}).get("class_type")

    def steps(self, node, value, maximum):
        if maximum <= 0:
            return
        value = max(0, min(int(value), int(maximum)))
        self.has_steps = True
        self.progress.emit("sampling", 25 + round(63 * value / maximum), message=f"采样 {value}/{maximum}",
                           current_step=value, total_steps=int(maximum), node_type=self.node_type(node), throttle=value < maximum)


@contextmanager
def listen(cfg, binding, observer, enabled):
    client_id = binding.get("client_id")
    stopped = threading.Event()
    sockets = []

    def run():
        parts = urlsplit(binding["base_url"])
        cls = http.client.HTTPSConnection if parts.scheme in ("https", "wss") else http.client.HTTPConnection
        conn = cls(parts.hostname, parts.port, timeout=3)
        try:
            conn.connect()
            sock = conn.sock
            if stopped.is_set():
                return
            key = base64.b64encode(os.urandom(16)).decode()
            headers = dict(auth_headers(cfg), Upgrade="websocket", Connection="Upgrade")
            headers.update({"Sec-WebSocket-Key": key, "Sec-WebSocket-Version": "13"})
            conn.request("GET", parts.path.rstrip("/") + "/ws?" + urlencode({"clientId": client_id}), headers=headers)
            with http.client.HTTPResponse(sock) as reply:
                reply.begin()
                accept = hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()
                if (reply.status != 101 or reply.getheader("Upgrade", "").lower() != "websocket"
                        or reply.getheader("Sec-WebSocket-Accept") != base64.b64encode(accept).decode()):
                    return
                sockets.append(sock)
                if stopped.is_set():
                    return
                sock.settimeout(None)
                for event in messages(reply.fp, sock.sendall):
                    with observer.progress.lock:
                        if stopped.is_set():
                            return
                        observer.event(event)
        except (OSError, EOFError, ValueError, TypeError, AttributeError, KeyError, http.client.HTTPException):
            pass
        finally:
            conn.close()

    if enabled and client_id:
        threading.Thread(target=run, daemon=True, name="comfy-progress").start()
    try:
        yield
    finally:
        with observer.progress.lock:
            stopped.set()
        if sockets:
            try:
                sockets[0].shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
