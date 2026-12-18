"""On-demand AutoDL.Art Pro API power manager (auto-wake, dynamic 6006 URL discovery, error-hold & idle auto-shutdown)."""
from __future__ import annotations

import re
from dataclasses import dataclass, field
import http.client
import json
import threading
import time
import urllib.parse
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlsplit


class ConflictError(RuntimeError):
    """Raised when an operation cannot proceed due to active local or remote work."""


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def mask_uuid(instance_uuid: str) -> str:
    raw = (instance_uuid or "").strip()
    if not raw:
        return ""
    return f"{raw[:8]}***" if len(raw) > 8 else "***"


def mask_host(raw_url: str) -> str:
    if not raw_url:
        return ""
    try:
        host = urlsplit(raw_url).hostname or ""
        return f"{host[:1]}***" if host else ""
    except Exception:
        return ""


def extract_service_url(snapshot: dict[str, Any]) -> str:
    raw = str(snapshot.get("service_6006_domain") or snapshot.get("custom_service_url") or "").strip().rstrip("/")
    if not raw:
        return ""
    if raw.startswith(("http://", "https://")):
        return raw
    return f"https://{raw}"


def is_out_of_stock(resp: dict[str, Any]) -> bool:
    code = str(resp.get("code") or "")
    msg = str(resp.get("msg") or "")
    return code == "InternalError" or any(kw in msg for kw in ("库存", "stock", "capacity", "资源不足"))


def _remote_headers(cfg: dict[str, Any]) -> dict[str, str]:
    token = (cfg.get("REMOTE_COMFY_TOKEN") or "").strip()
    if not token:
        return {}
    key = (cfg.get("REMOTE_COMFY_AUTH_HEADER") or "Authorization").strip() or "Authorization"
    val = f"Bearer {token}" if key.lower() == "authorization" else token
    return {key: val}


def _comfy_get_json(base_url: str, route: str, cfg: dict[str, Any], timeout: int = 4) -> tuple[int, Any]:
    parts = urlsplit(base_url)
    if parts.scheme not in ("https", "http") or not parts.hostname:
        return 0, None
    cls = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
    conn = cls(parts.hostname, parts.port, timeout=timeout)
    try:
        conn.request("GET", parts.path.rstrip("/") + route, headers=_remote_headers(cfg))
        resp = conn.getresponse()
        raw = resp.read()
        if not 200 <= resp.status < 300:
            return resp.status, None
        try:
            return resp.status, json.loads(raw.decode("utf-8", errors="replace"))
        except Exception:
            return resp.status, None
    except Exception:
        return 0, None
    finally:
        conn.close()


def probe_comfy_ready(base_url: str, cfg: dict[str, Any], timeout: int = 4) -> bool:
    status, _ = _comfy_get_json(base_url, "/history?max_items=1", cfg, timeout=timeout)
    return 200 <= status < 300


def probe_comfy_queue_busy(base_url: str, cfg: dict[str, Any], timeout: int = 4) -> bool | None:
    status, data = _comfy_get_json(base_url, "/queue", cfg, timeout=timeout)
    if not (200 <= status < 300) or not isinstance(data, dict):
        return None
    running = data.get("queue_running") or []
    pending = data.get("queue_pending") or []
    return bool(running or pending)


class AutodlProClient:
    """Minimal stdlib client for AutoDL.Art Container Instance Pro API."""

    def __init__(self, token: str, host: str = "www.autodl.art", timeout: int = 20) -> None:
        self._token = (token or "").strip()
        self.host = (host or "www.autodl.art").strip()
        self.timeout = timeout

    def _request(self, method: str, path: str, body: dict[str, Any] | None = None) -> tuple[int, dict[str, Any]]:
        headers = {
            "Authorization": self._token,
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "aigc-director-studio/1.0",
        }
        payload = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
        conn = http.client.HTTPSConnection(self.host, timeout=self.timeout)
        try:
            conn.request(method, path, body=payload, headers=headers)
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8", errors="replace")
            try:
                parsed = json.loads(raw)
                if not isinstance(parsed, dict):
                    parsed = {"code": "NonDict", "data": parsed, "msg": ""}
            except Exception:
                parsed = {"code": "InvalidJSON", "data": None, "msg": raw[:300]}
            return resp.status, parsed
        finally:
            conn.close()

    def _get_with_body_fallback(self, path: str, instance_uuid: str) -> dict[str, Any]:
        status, data = self._request("GET", path, {"instance_uuid": instance_uuid})
        if status == 200 and data.get("code") == "Success":
            return data
        qpath = f"{path}?{urllib.parse.urlencode({'instance_uuid': instance_uuid})}"
        status2, data2 = self._request("GET", qpath, None)
        if status2 == 200 and data2.get("code") == "Success":
            return data2
        raise RuntimeError(f"AutoDL 状态查询失败 (HTTP {status2 or status})")

    def get_status(self, instance_uuid: str) -> str:
        resp = self._get_with_body_fallback("/api/v1/adl_dev/dev/instance/pro/status", instance_uuid)
        return str(resp.get("data") or "")

    def get_snapshot(self, instance_uuid: str) -> dict[str, Any]:
        resp = self._get_with_body_fallback("/api/v1/adl_dev/dev/instance/pro/snapshot", instance_uuid)
        return dict(resp.get("data") or {})

    def power_on(self, instance_uuid: str) -> dict[str, Any]:
        status, data = self._request(
            "POST",
            "/api/v1/adl_dev/dev/instance/pro/power_on",
            {"instance_uuid": instance_uuid, "payload": "gpu"},
        )
        if status != 200:
            if is_out_of_stock(data):
                return data
            raise RuntimeError(f"AutoDL 开机请求失败 (HTTP {status})")
        return data

    def power_off(self, instance_uuid: str) -> dict[str, Any]:
        status, data = self._request(
            "POST",
            "/api/v1/adl_dev/dev/instance/pro/power_off",
            {"instance_uuid": instance_uuid},
        )
        if status != 200 or data.get("code") != "Success":
            raise RuntimeError(f"AutoDL 关机请求失败 (HTTP {status})")
        return data


@dataclass
class _SlotState:
    uuid: str
    label: str
    manual_only: bool = False
    op_lock: Any = field(default_factory=threading.RLock)
    phase: str = "idle"
    instance_status: str = ""
    url: str = ""
    comfy_ready: bool = False
    queue_busy: bool | None = None
    error_hold: bool = False
    last_error: str | None = None
    message: str = ""
    last_activity_mono: float | None = None
    checked_mono: float | None = None
    checked_at: str | None = None


class NoCapacity(RuntimeError):
    pass


def manual_only_slots(cfg):
    extras = cfg.get("AUTODL_EXTRA_INSTANCES_JSON") or []
    if isinstance(extras, str):
        extras = json.loads(extras)
    if not isinstance(extras, list):
        return set()
    return {
        str(item["slot"])
        for item in extras
        if isinstance(item, dict) and item.get("slot") and (item["slot"] == "quality" or item.get("manualOnly") or item.get("manual_only"))
    }


def slot_definitions(cfg):
    slots = {}
    for name, label in (("primary", "主实例"), ("backup", "备用实例")):
        uid = cfg.get(f"AUTODL_{name.upper()}_INSTANCE_UUID")
        if uid:
            slots[name] = (uid, label)
    extras = cfg.get("AUTODL_EXTRA_INSTANCES_JSON") or []
    if isinstance(extras, str):
        extras = json.loads(extras)
    if not isinstance(extras, list):
        raise ValueError("额外实例配置须为数组")
    for item in extras:
        name = item.get("slot") if isinstance(item, dict) else None
        if not isinstance(name, str) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", name):
            raise ValueError("额外实例槽位名称无效")
        if name in {"auto", "primary", "backup"} or name in slots or not item.get("uuid"):
            raise ValueError("额外实例槽位重复或缺少实例 ID")
        slots[name] = (item["uuid"], str(item.get("label") or name))
    preferred = cfg.get("AUTODL_PREFERRED_SLOT", "primary")
    return dict(sorted(slots.items(), key=lambda item: item[0] != preferred))


class AutodlPowerManager:
    def __init__(self, *, client_factory=None, probe_ready_fn=None, probe_queue_busy_fn=None,
                 sleep_fn=time.sleep, monotonic_fn=time.monotonic):
        self._client_factory = client_factory or (lambda token, host: AutodlProClient(token, host))
        self._ready = probe_ready_fn or probe_comfy_ready
        self._queue = probe_queue_busy_fn or probe_comfy_queue_busy
        self._sleep = sleep_fn
        self._clock = monotonic_fn
        self._lock = threading.RLock()
        self._states = {}
        self._waking_requests = set()
        self._active_slot = None

    @staticmethod
    def configured_slots(cfg):
        return [(name, uid) for name, (uid, _) in slot_definitions(cfg).items()]

    @classmethod
    def is_configured(cls, cfg):
        return bool(cfg.get("AUTODL_TOKEN") and cls.configured_slots(cfg))

    @staticmethod
    def idle_minutes(cfg):
        try:
            return max(0, int(cfg.get("AUTODL_IDLE_SHUTDOWN_MINUTES", 20)))
        except (ValueError, TypeError):
            return 20

    def _pool(self, cfg, slot=None):
        definitions = slot_definitions(cfg) if cfg.get("AUTODL_TOKEN") else {}
        manual = manual_only_slots(cfg) if cfg.get("AUTODL_TOKEN") else set()
        with self._lock:
            pool = {}
            for name, (uid, label) in definitions.items():
                state = self._states.get(name)
                if state is None or state.uuid != uid:
                    state = self._states[name] = _SlotState(uid, label, manual_only=name in manual)
                else:
                    state.label = label
                    state.manual_only = name in manual
                pool[name] = state
        if slot is not None:
            if slot not in pool:
                raise ValueError("未配置指定的 AutoDL 槽位")
            return {slot: pool[slot]}
        return pool

    def _client(self, cfg):
        return self._client_factory(cfg["AUTODL_TOKEN"], cfg.get("AUTODL_API_HOST", "www.autodl.art"))

    def _stamp(self, state):
        state.checked_mono = self._clock()
        state.checked_at = _now_iso()

    def _refresh(self, cfg, state, ttl):
        if state.checked_mono is not None and self._clock() - state.checked_mono < ttl:
            return
        client = self._client(cfg)
        state.instance_status = client.get_status(state.uuid).lower()
        running = state.instance_status == "running"
        state.url = extract_service_url(client.get_snapshot(state.uuid)) if running else ""
        state.comfy_ready = bool(state.url and self._ready(state.url, cfg))
        state.queue_busy = self._queue(state.url, cfg) if state.comfy_ready else None
        if running:
            state.phase = "ready" if state.comfy_ready else "waiting_comfy"
            state.message = "云端显卡已开机就绪" if state.comfy_ready else "正在等待 ComfyUI 启动"
            if state.last_activity_mono is None:
                state.last_activity_mono = self._clock()
        elif state.instance_status in ("starting", "creating", "booting"):
            state.phase = "waking"
        else:
            state.phase = "idle"
            state.message = "未开机不计费；点生成视频会自动开机"
            state.error_hold = False
            state.last_activity_mono = None
        self._stamp(state)

    def get_public_status(self, cfg, *, refresh=False, cached_only=False):
        pool = self._pool(cfg)
        rows = []
        minutes = self.idle_minutes(cfg)
        for name, state in pool.items():
            if not cached_only and state.op_lock.acquire(False):
                try:
                    self._refresh(cfg, state, 5 if refresh else 30)
                except Exception:
                    state.phase = "error"
                    state.last_error = "查询实例状态失败"
                    self._stamp(state)
                finally:
                    state.op_lock.release()
            remaining = None
            if minutes and state.last_activity_mono is not None and not state.error_hold:
                remaining = max(0, round(minutes * 60 - self._clock() + state.last_activity_mono))
            rows.append(dict(slot=name, label=state.label, manualOnly=state.manual_only, configured=True, phase=state.phase, instanceStatus=state.instance_status,
                             maskedInstance=mask_uuid(state.uuid), maskedHost=mask_host(state.url),
                             comfyReady=state.comfy_ready, queueBusy=state.queue_busy, idleRemainingSeconds=remaining,
                             errorHold=state.error_hold, message=state.message, lastError=state.last_error,
                             checkedAt=state.checked_at))
        picked = next((r for r in rows if r["slot"] == self._active_slot), None)
        if not picked or picked["phase"] not in ("ready", "waking", "waiting_comfy"):
            picked = next((r for r in rows if r["comfyReady"]), picked or (rows[0] if rows else dict(
                instanceStatus="", maskedHost="", maskedInstance="", comfyReady=False, idleRemainingSeconds=None,
                message="", lastError=None, checkedAt=None)))
        return dict(picked, activeSlot=picked.get("slot"), configured=bool(rows), phase=picked.get("phase", "unconfigured"),
                    idleShutdownMinutes=minutes, errorHold=picked.get("errorHold", False), slots=rows,
                    concurrencyMode=cfg.get("AUTODL_CONCURRENCY_MODE", "failover"),
                    preferredSlot=cfg.get("AUTODL_PREFERRED_SLOT", "primary"))

    def candidates(self, cfg, busy_slots=(), parallel=False):
        client = self._client(cfg)
        ready, stopped, busy = [], [], []
        pool = {name: state for name, state in self._pool(cfg).items() if not state.manual_only}
        for name, state in pool.items():
            if parallel and name in busy_slots:
                busy.append(name)
                continue
            status = client.get_status(state.uuid).lower()
            if status in ("running", "starting", "booting", "creating"):
                if not parallel:
                    return [name] + [other for other in pool if other != name]
                if status == "running":
                    url = extract_service_url(client.get_snapshot(state.uuid))
                    if url and self._queue(url, cfg):
                        busy.append(name)
                        continue
                ready.append(name)
            else:
                stopped.append(name)
        return ready + stopped + busy

    def ensure_ready(self, cfg, *, slot=None, allow_parallel_spillover=None, busy_slots=None,
                     wait_comfy=True, wake_timeout_s=240, comfy_timeout_s=180, progress_cb=None):
        pool = self._pool(cfg, slot)
        if not pool:
            raise RuntimeError("尚未配置 AutoDL 实例")
        parallel = cfg.get("AUTODL_CONCURRENCY_MODE") == "parallel" if allow_parallel_spillover is None else allow_parallel_spillover
        names = [slot] if slot else self.candidates(cfg, busy_slots or (), parallel)
        client = self._client(cfg)
        for name in names:
            state = pool[name]
            with state.op_lock:
                self._active_slot = name
                try:
                    status = client.get_status(state.uuid).lower()
                    if status not in ("running", "starting", "booting", "creating"):
                        state.phase = "waking"
                        state.message = "正在启动云端显卡"
                        if progress_cb:
                            progress_cb(state.message)
                        resp = client.power_on(state.uuid)
                        if resp.get("code") != "Success":
                            if is_out_of_stock(resp):
                                raise NoCapacity("云端实例库存不足")
                            raise RuntimeError("云端实例开机失败")
                    deadline = self._clock() + wake_timeout_s
                    while self._clock() < deadline:
                        state.instance_status = client.get_status(state.uuid).lower()
                        if state.instance_status == "running":
                            state.url = extract_service_url(client.get_snapshot(state.uuid))
                            if state.url:
                                break
                        self._sleep(3)
                    else:
                        raise TimeoutError("等待云端显卡开机超时")
                    state.phase = "waiting_comfy"
                    state.message = "正在等待 ComfyUI 启动"
                    if progress_cb:
                        progress_cb(state.message)
                    if wait_comfy:
                        deadline = self._clock() + comfy_timeout_s
                        while not self._ready(state.url, cfg):
                            if self._clock() >= deadline:
                                raise TimeoutError("等待 ComfyUI 超时")
                            self._sleep(3)
                        state.phase, state.comfy_ready = "ready", True
                        state.message = "云端显卡已开机就绪"
                    state.last_activity_mono = self._clock()
                    state.last_error = None
                    self._stamp(state)
                    return name, state.url
                except NoCapacity:
                    state.phase, state.last_error = "error", "库存不足"
                    self._stamp(state)
                except Exception as exc:
                    state.phase, state.last_error = "error", "云端显卡启动失败"
                    self._stamp(state)
                    if isinstance(exc, TimeoutError):
                        raise
                    raise RuntimeError(state.last_error) from None
        raise NoCapacity("云端实例库存不足")

    def start_wake_async(self, cfg, *, slot=None):
        pool = self._pool(cfg, slot)
        if not pool:
            raise ValueError("尚未配置 AutoDL 实例")

        requested = slot or next((n for n, s in pool.items() if not s.manual_only), None)
        if not requested:
            raise ValueError("当前仅有手动实例，请明确选择云端槽位")
        with self._lock:
            if requested in self._waking_requests:
                return self.get_public_status(cfg, cached_only=True)
            self._waking_requests.add(requested)
            self._active_slot = requested
            state = pool[requested]
            if not state.comfy_ready:
                state.phase = "waking"
                state.message = "正在启动云端显卡"
            snapshot = self.get_public_status(cfg, cached_only=True)

        def wake():
            try:
                self.ensure_ready(cfg, slot=slot)
            except Exception:
                with self._lock:
                    state.phase, state.last_error = "error", "云端显卡启动失败"
            finally:
                with self._lock:
                    self._waking_requests.discard(requested)

        threading.Thread(target=wake, daemon=True).start()
        return snapshot

    def restore_binding(self, cfg, slot, url):
        state = self._pool(cfg, slot)[slot]
        with state.op_lock:
            self._active_slot = slot
            state.url = url
            state.last_activity_mono = self._clock()

    def on_job_started(self, slot=None):
        self.on_job_finished(True, slot)

    def on_job_finished(self, success, slot=None, *, submitted=True):
        state = self._states.get(slot or self._active_slot)
        if state:
            with state.op_lock:
                state.last_activity_mono = self._clock()
                state.error_hold = submitted and not success

    def _stop(self, client, cfg, state, name, active):
        if active(name):
            raise ConflictError("当前还有任务正在生成")
        if client.get_status(state.uuid).lower() != "running":
            return False
        url = extract_service_url(client.get_snapshot(state.uuid))
        state.queue_busy = self._queue(url, cfg) if url else None
        if state.queue_busy is not False:
            raise ConflictError("云端仍有排队任务或无法确认队列状态")
        if active(name):
            raise ConflictError("当前还有任务正在生成")
        client.power_off(state.uuid)
        state.phase, state.instance_status = "idle", "shutdown"
        state.url, state.comfy_ready, state.error_hold = "", False, False
        state.last_activity_mono = state.last_error = None
        state.message = "云端显卡已关机停表"
        self._stamp(state)
        return True

    def power_off_now(self, cfg, *, slot=None, has_active_jobs_fn, active_slots_fn=None):
        pool = self._pool(cfg, slot)
        active = lambda name: name in active_slots_fn() if active_slots_fn else has_active_jobs_fn()
        conflict = None
        stopped = False
        for name, state in pool.items():
            with state.op_lock:
                try:
                    stopped |= self._stop(self._client(cfg), cfg, state, name, active)
                except ConflictError as exc:
                    conflict = exc
        if conflict and not stopped:
            raise conflict
        return self.get_public_status(cfg)

    def check_idle_shutdown(self, cfg, *, has_active_jobs_fn, active_slots_fn=None):
        minutes = self.idle_minutes(cfg)
        hold_minutes = cfg.get("AUTODL_ERROR_HOLD_MAX_MINUTES", 60)
        active = lambda name: name in active_slots_fn() if active_slots_fn else has_active_jobs_fn()
        stopped = False
        for name, state in self._pool(cfg).items():
            if not (minutes or state.error_hold) or not state.op_lock.acquire(False):
                continue
            try:
                self._refresh(cfg, state, 30)
                if state.instance_status != "running" or state.last_activity_mono is None:
                    continue
                timeout = hold_minutes if state.error_hold else minutes
                if self._clock() - state.last_activity_mono >= timeout * 60:
                    stopped |= self._stop(self._client(cfg), cfg, state, name, active)
            except ConflictError:
                if not state.error_hold:
                    state.last_activity_mono = self._clock()
            except Exception:
                continue
            finally:
                state.op_lock.release()
        return stopped


AUTODL_MANAGER = AutodlPowerManager()
