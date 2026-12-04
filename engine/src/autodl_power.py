"""On-demand AutoDL.Art Pro API power manager (auto-wake, dynamic 6006 URL discovery, error-hold & idle auto-shutdown)."""
from __future__ import annotations

import http.client
import json
import threading
import time
import urllib.parse
from datetime import datetime, timezone
from typing import Any, Callable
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
        raise RuntimeError(f"AutoDL GET {path} 失败 (http={status2 or status}): {data2.get('msg') or data.get('msg') or data.get('code')}")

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
            raise RuntimeError(f"AutoDL 开机请求失败 (HTTP {status}): {data.get('msg') or data.get('code')}")
        return data

    def power_off(self, instance_uuid: str) -> dict[str, Any]:
        status, data = self._request(
            "POST",
            "/api/v1/adl_dev/dev/instance/pro/power_off",
            {"instance_uuid": instance_uuid},
        )
        if status != 200 or data.get("code") != "Success":
            raise RuntimeError(f"AutoDL 关机请求失败 (HTTP {status}): {data.get('msg') or data.get('code')}")
        return data


class AutodlPowerManager:
    """Thread-safe controller for on-demand wake, ComfyUI readiness, error-hold, and idle power-off."""

    def __init__(
        self,
        *,
        client_factory: Callable[[str, str], Any] | None = None,
        probe_ready_fn: Callable[[str, dict[str, Any]], bool] | None = None,
        probe_queue_busy_fn: Callable[[str, dict[str, Any]], bool | None] | None = None,
        sleep_fn: Callable[[float], None] = time.sleep,
        monotonic_fn: Callable[[], float] = time.monotonic,
    ) -> None:
        self._client_factory = client_factory or (lambda token, host: AutodlProClient(token, host=host))
        self._probe_ready_fn = probe_ready_fn or probe_comfy_ready
        self._probe_queue_busy_fn = probe_queue_busy_fn or probe_comfy_queue_busy
        self._sleep = sleep_fn
        self._monotonic = monotonic_fn

        self._state_lock = threading.Lock()
        self._op_lock = threading.Lock()

        self._phase: str = "idle"
        self._instance_status: str = ""
        self._active_slot: str | None = None
        self._active_uuid: str = ""
        self._active_url: str = ""
        self._comfy_ready: bool | None = None
        self._error_hold: bool = False
        self._last_error: str | None = None
        self._message: str = ""
        self._last_activity_mono: float | None = None
        self._checked_mono: float | None = None
        self._checked_at: str | None = None

    @staticmethod
    def configured_slots(cfg: dict[str, Any]) -> list[tuple[str, str]]:
        out: list[tuple[str, str]] = []
        for slot in ("primary", "backup"):
            uid = str(cfg.get(f"AUTODL_{slot.upper()}_INSTANCE_UUID") or "").strip()
            if uid:
                out.append((slot, uid))
        return out

    @classmethod
    def is_configured(cls, cfg: dict[str, Any]) -> bool:
        return bool(str(cfg.get("AUTODL_TOKEN") or "").strip() and cls.configured_slots(cfg))

    @staticmethod
    def idle_minutes(cfg: dict[str, Any]) -> int:
        try:
            return max(0, int(cfg.get("AUTODL_IDLE_SHUTDOWN_MINUTES", 20)))
        except (TypeError, ValueError):
            return 20

    def _make_client(self, cfg: dict[str, Any]) -> Any:
        token = str(cfg.get("AUTODL_TOKEN") or "").strip()
        host = str(cfg.get("AUTODL_API_HOST") or "www.autodl.art").strip()
        return self._client_factory(token, host)

    def _snapshot_public_locked(self, cfg: dict[str, Any]) -> dict[str, Any]:
        idle_min = self.idle_minutes(cfg)
        slots = self.configured_slots(cfg)
        fallback_uuid = slots[0][1] if slots else ""
        shown_uuid = self._active_uuid or fallback_uuid
        idle_remaining: int | None = None
        if (
            self._phase == "ready"
            and idle_min > 0
            and not self._error_hold
            and self._last_activity_mono is not None
        ):
            elapsed = max(0.0, self._monotonic() - self._last_activity_mono)
            idle_remaining = max(0, int(round(idle_min * 60 - elapsed)))
        return {
            "configured": True,
            "phase": self._phase,
            "instanceStatus": self._instance_status,
            "activeSlot": self._active_slot or (slots[0][0] if slots else None),
            "maskedInstance": mask_uuid(shown_uuid),
            "maskedHost": mask_host(self._active_url),
            "comfyReady": self._comfy_ready,
            "idleShutdownMinutes": idle_min,
            "idleRemainingSeconds": idle_remaining,
            "errorHold": self._error_hold,
            "message": self._message,
            "lastError": self._last_error,
            "checkedAt": self._checked_at,
        }

    def get_public_status(self, cfg: dict[str, Any], *, refresh: bool = False) -> dict[str, Any]:
        if not self.is_configured(cfg):
            return {
                "configured": False,
                "phase": "unconfigured",
                "idleShutdownMinutes": self.idle_minutes(cfg),
                "errorHold": False,
            }

        now_mono = self._monotonic()
        with self._state_lock:
            if self._phase in ("waking", "waiting_comfy", "stopping"):
                return self._snapshot_public_locked(cfg)
            if self._checked_mono is not None:
                ttl = 5.0 if refresh else 30.0
                if now_mono - self._checked_mono < ttl:
                    return self._snapshot_public_locked(cfg)

        try:
            client = self._make_client(cfg)
            slots = self.configured_slots(cfg)
            # Order check with currently known active slot first so a running backup stays visible
            ordered = sorted(slots, key=lambda item: 0 if item[0] == self._active_slot else 1)
            picked: tuple[str, str, str, dict[str, Any] | None] | None = None
            first_probe: tuple[str, str, str] | None = None
            for slot, uid in ordered:
                st = str(client.get_status(uid) or "").strip()
                if first_probe is None:
                    first_probe = (slot, uid, st)
                if st.lower() == "running":
                    snap = client.get_snapshot(uid)
                    picked = (slot, uid, st, snap)
                    break

            checked_at = _now_iso()
            check_mono = self._monotonic()
            if picked is not None:
                slot, uid, st, snap = picked
                url = extract_service_url(snap or {})
                ready = bool(url and self._probe_ready_fn(url, cfg))
                with self._state_lock:
                    if self._phase in ("waking", "waiting_comfy", "stopping"):
                        return self._snapshot_public_locked(cfg)
                    self._active_slot = slot
                    self._active_uuid = uid
                    self._active_url = url
                    self._instance_status = st
                    self._comfy_ready = ready
                    self._checked_mono = check_mono
                    self._checked_at = checked_at
                    if ready:
                        self._phase = "ready"
                        self._last_error = None
                        self._message = "云端显卡已开机就绪"
                        if self._last_activity_mono is None:
                            self._last_activity_mono = check_mono
                    else:
                        self._phase = "waiting_comfy"
                        self._message = "云端显卡已开机，正在等待 ComfyUI 6006 启动..."
                    return self._snapshot_public_locked(cfg)

            assert first_probe is not None
            slot, uid, st = first_probe
            with self._state_lock:
                if self._phase in ("waking", "waiting_comfy", "stopping"):
                    return self._snapshot_public_locked(cfg)
                self._active_slot = slot
                self._active_uuid = uid
                self._active_url = ""
                self._instance_status = st
                self._comfy_ready = False
                self._checked_mono = check_mono
                self._checked_at = checked_at
                if refresh:
                    self._last_error = None
                if st.lower() in ("starting", "booting", "creating"):
                    self._phase = "waking"
                    self._message = "云端显卡正在开机中，请稍候..."
                elif self._last_error:
                    self._phase = "error"
                else:
                    self._phase = "idle"
                    self._error_hold = False
                    self._last_activity_mono = None
                    self._message = "未开机不计费；点生成视频会自动开机"
                return self._snapshot_public_locked(cfg)
        except Exception as exc:
            with self._state_lock:
                self._checked_mono = self._monotonic()
                self._checked_at = _now_iso()
                self._last_error = str(exc)
                if self._phase not in ("waking", "waiting_comfy", "stopping"):
                    self._phase = "error"
                    self._message = str(exc)
                return self._snapshot_public_locked(cfg)

    def _wait_slot_ready(
        self,
        slot: str,
        uid: str,
        client: Any,
        cfg: dict[str, Any],
        *,
        wait_comfy: bool,
        wake_timeout_s: int,
        comfy_timeout_s: int,
        progress_cb: Callable[[str], None] | None,
    ) -> str:
        wake_deadline = self._monotonic() + wake_timeout_s
        url = ""
        last_status = ""
        while self._monotonic() < wake_deadline:
            last_status = str(client.get_status(uid) or "").strip()
            if last_status.lower() == "running":
                snap = client.get_snapshot(uid)
                url = extract_service_url(snap)
                if url:
                    break
            elif last_status.lower() in ("shutdown", "stopped", "stop") and url:
                break
            self._sleep(3.0)

        if last_status.lower() != "running" or not url:
            raise TimeoutError(f"云端显卡未在 {wake_timeout_s} 秒内就绪 (当前状态: {last_status or '未知'})")

        with self._state_lock:
            self._active_slot = slot
            self._active_uuid = uid
            self._active_url = url
            self._instance_status = "running"
            self._comfy_ready = False
            self._phase = "waiting_comfy"
            self._message = "云端显卡已开机，正在等待 ComfyUI 6006 启动就绪..."
        if progress_cb:
            progress_cb("云端显卡已开机，正在等待 ComfyUI 6006 启动就绪...")

        if wait_comfy:
            comfy_deadline = self._monotonic() + comfy_timeout_s
            while self._monotonic() < comfy_deadline:
                if self._probe_ready_fn(url, cfg):
                    now_mono = self._monotonic()
                    with self._state_lock:
                        self._phase = "ready"
                        self._comfy_ready = True
                        self._error_hold = False
                        self._last_error = None
                        self._message = "云端显卡已开机就绪"
                        self._last_activity_mono = now_mono
                        self._checked_mono = now_mono
                        self._checked_at = _now_iso()
                    return url
                self._sleep(3.0)
            raise TimeoutError("云端显卡已开机，但等待 ComfyUI 6006 超时，请确认实例已配置开机命令 /root/start_comfyui_6006.sh")

        return url

    def ensure_ready(
        self,
        cfg: dict[str, Any],
        *,
        wait_comfy: bool = True,
        wake_timeout_s: int = 240,
        comfy_timeout_s: int = 180,
        progress_cb: Callable[[str], None] | None = None,
    ) -> tuple[str, str]:
        with self._op_lock:
            slots = self.configured_slots(cfg)
            if not slots:
                raise RuntimeError("尚未配置 AutoDL Token 或实例 ID")
            client = self._make_client(cfg)

            # Fast path when cached active URL still responds
            if self._active_slot and self._active_uuid and self._active_url:
                if self._probe_ready_fn(self._active_url, cfg):
                    now_mono = self._monotonic()
                    with self._state_lock:
                        self._phase = "ready"
                        self._comfy_ready = True
                        self._last_error = None
                        self._last_activity_mono = now_mono
                        self._checked_mono = now_mono
                        self._checked_at = _now_iso()
                    return self._active_slot, self._active_url

            # Check if any configured slot is already running or booting before triggering power_on
            slot_states: list[tuple[str, str, str]] = []
            for slot, uid in slots:
                st = str(client.get_status(uid) or "").strip()
                slot_states.append((slot, uid, st))
                if st.lower() in ("running", "starting", "booting", "creating"):
                    with self._state_lock:
                        self._active_slot = slot
                        self._active_uuid = uid
                        self._instance_status = st
                        self._phase = "waiting_comfy" if st.lower() == "running" else "waking"
                        self._message = (
                            "检测到云端显卡已开机，正在确认服务连通..."
                            if st.lower() == "running"
                            else "检测到云端显卡正在开机中，请稍候..."
                        )
                    if progress_cb:
                        progress_cb(self._message)
                    try:
                        url = self._wait_slot_ready(
                            slot,
                            uid,
                            client,
                            cfg,
                            wait_comfy=wait_comfy,
                            wake_timeout_s=wake_timeout_s,
                            comfy_timeout_s=comfy_timeout_s,
                            progress_cb=progress_cb,
                        )
                        return slot, url
                    except Exception as exc:
                        with self._state_lock:
                            self._phase = "error"
                            self._last_error = str(exc)
                            self._message = str(exc)
                        raise

            attempts: list[str] = []
            for idx, (slot, uid, _) in enumerate(slot_states):
                slot_label = "主实例" if slot == "primary" else "备用实例"
                wake_msg = f"正在启动云端显卡（{slot_label}，预计 40–90 秒）..."
                with self._state_lock:
                    self._active_slot = slot
                    self._active_uuid = uid
                    self._active_url = ""
                    self._instance_status = "starting"
                    self._comfy_ready = False
                    self._error_hold = False
                    self._last_error = None
                    self._phase = "waking"
                    self._message = wake_msg
                if progress_cb:
                    progress_cb(wake_msg)

                try:
                    resp = client.power_on(uid)
                    if resp.get("code") == "Success":
                        url = self._wait_slot_ready(
                            slot,
                            uid,
                            client,
                            cfg,
                            wait_comfy=wait_comfy,
                            wake_timeout_s=wake_timeout_s,
                            comfy_timeout_s=comfy_timeout_s,
                            progress_cb=progress_cb,
                        )
                        return slot, url
                    err_detail = str(resp.get("msg") or resp.get("code") or "开机被拒绝")
                    attempts.append(f"{slot_label}: {err_detail}")
                    if is_out_of_stock(resp) and idx + 1 < len(slot_states):
                        continue
                    raise RuntimeError(f"云端显卡开机失败: {err_detail}")
                except Exception as exc:
                    err_msg = str(exc)
                    if idx + 1 < len(slot_states) and any(kw in err_msg for kw in ("库存", "stock", "capacity", "资源不足")):
                        attempts.append(f"{slot_label}: {err_msg}")
                        continue
                    with self._state_lock:
                        self._phase = "error"
                        self._last_error = err_msg
                        self._message = err_msg
                        self._checked_mono = self._monotonic()
                        self._checked_at = _now_iso()
                    raise

            summary = "云端显卡均无法开机: " + "；".join(attempts)
            with self._state_lock:
                self._phase = "error"
                self._last_error = summary
                self._message = summary
                self._checked_mono = self._monotonic()
                self._checked_at = _now_iso()
            raise RuntimeError(summary)

    def start_wake_async(self, cfg: dict[str, Any]) -> dict[str, Any]:
        if not self.is_configured(cfg):
            raise RuntimeError("尚未配置 AutoDL Token 或实例 ID")
        with self._state_lock:
            if self._phase in ("waking", "waiting_comfy", "ready"):
                return self._snapshot_public_locked(cfg)
            slots = self.configured_slots(cfg)
            self._active_slot = slots[0][0]
            self._active_uuid = slots[0][1]
            self._phase = "waking"
            self._last_error = None
            self._error_hold = False
            self._message = "正在启动云端显卡（预计 40–90 秒）..."
            snapshot = self._snapshot_public_locked(cfg)

        def worker() -> None:
            try:
                self.ensure_ready(cfg)
            except Exception as exc:
                with self._state_lock:
                    self._phase = "error"
                    self._last_error = str(exc)
                    self._message = str(exc)

        threading.Thread(target=worker, name="autodl-wake-async", daemon=True).start()
        return snapshot

    def power_off_now(self, cfg: dict[str, Any], *, has_active_jobs_fn: Callable[[], bool]) -> dict[str, Any]:
        if not self.is_configured(cfg):
            raise RuntimeError("尚未配置 AutoDL Token 或实例 ID")
        if has_active_jobs_fn():
            raise ConflictError("当前还有视频或图片正在生成，不能立即关机，请等任务完成后再试。")

        with self._op_lock:
            if has_active_jobs_fn():
                raise ConflictError("当前还有视频或图片正在生成，不能立即关机，请等任务完成后再试。")
            client = self._make_client(cfg)
            slots = self.configured_slots(cfg)
            running_targets: list[tuple[str, str, str]] = []
            for slot, uid in slots:
                st = str(client.get_status(uid) or "").strip()
                if st.lower() == "running":
                    snap = client.get_snapshot(uid)
                    url = extract_service_url(snap)
                    if url and self._probe_queue_busy_fn(url, cfg) is True:
                        raise ConflictError("云端显卡上仍有正在排队的任务，为防打断出片已阻止关机，请稍后再试。")
                    running_targets.append((slot, uid, url))

            with self._state_lock:
                self._phase = "stopping"
                self._message = "正在关机停表..."

            for _, uid, _ in running_targets:
                client.power_off(uid)

            now_mono = self._monotonic()
            with self._state_lock:
                self._phase = "idle"
                self._instance_status = "shutdown"
                self._active_url = ""
                self._comfy_ready = False
                self._error_hold = False
                self._last_error = None
                self._last_activity_mono = None
                self._checked_mono = now_mono
                self._checked_at = _now_iso()
                self._message = "云端显卡已关机停表"
                return self._snapshot_public_locked(cfg)

    def on_job_started(self) -> None:
        with self._state_lock:
            self._error_hold = False
            self._last_activity_mono = self._monotonic()

    def on_job_finished(self, success: bool) -> None:
        with self._state_lock:
            self._last_activity_mono = self._monotonic()
            self._error_hold = not success

    def check_idle_shutdown(self, cfg: dict[str, Any], *, has_active_jobs_fn: Callable[[], bool]) -> bool:
        idle_min = self.idle_minutes(cfg)
        if not self.is_configured(cfg) or idle_min <= 0:
            return False

        with self._state_lock:
            if self._phase != "ready" or not self._active_uuid or self._error_hold or self._last_activity_mono is None:
                return False
            if self._monotonic() - self._last_activity_mono < idle_min * 60:
                return False

        if has_active_jobs_fn():
            with self._state_lock:
                self._last_activity_mono = self._monotonic()
            return False

        if not self._op_lock.acquire(blocking=False):
            return False
        try:
            with self._state_lock:
                if self._phase != "ready" or not self._active_uuid or self._error_hold or self._last_activity_mono is None:
                    return False
                if self._monotonic() - self._last_activity_mono < idle_min * 60:
                    return False
                uid = self._active_uuid
                url = self._active_url

            if has_active_jobs_fn():
                with self._state_lock:
                    self._last_activity_mono = self._monotonic()
                return False

            if url:
                busy = self._probe_queue_busy_fn(url, cfg)
                if busy is True:
                    with self._state_lock:
                        self._last_activity_mono = self._monotonic()
                    return False
                if busy is None:
                    return False

            client = self._make_client(cfg)
            st = str(client.get_status(uid) or "").strip()
            if st.lower() == "running":
                client.power_off(uid)

            now_mono = self._monotonic()
            with self._state_lock:
                self._phase = "idle"
                self._instance_status = "shutdown"
                self._active_url = ""
                self._comfy_ready = False
                self._last_activity_mono = None
                self._checked_mono = now_mono
                self._checked_at = _now_iso()
                self._message = f"云端显卡空闲满 {idle_min} 分钟，已自动关机停表"
            return True
        except Exception:
            return False
        finally:
            self._op_lock.release()


AUTODL_MANAGER = AutodlPowerManager()
