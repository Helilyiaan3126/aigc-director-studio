"""Unified HTTP API & minimal pre-shoot review workbench for H3 Engine (port 18199)."""
from __future__ import annotations

import json
import mimetypes
import sys
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

SRC_DIR = Path(__file__).resolve().parent
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

from autodl_power import AUTODL_MANAGER, ConflictError
from engine_settings import load_engine_config, configure_console, endpoint_status
from compiler import (
    ENGINE_ROOT,
    CompileError,
    compile_batch,
    list_profiles,
)
from executors import active_lanes, active_slots, enqueue_job, ensure_worker
from compute_targets import cloud_slots, list_compute_targets, tela_available
from local_hardware import annotate_profile_availability
import workflow_manager as workflows
from cloud_preflight import run_preflight
from review_store import (
    create_batch,
    create_job,
    get_batch,
    get_job,
    is_registered_preview_path,
    list_batches,
    list_jobs,
    set_batch_status,
)

WEB_INDEX = ENGINE_ROOT / "web" / "index.html"


def _visible_workflows(rows, cfg):
    pro = cfg.get("STUDIO_EDITION") == "pro"
    available = bool(cloud_slots(cfg) or tela_available(cfg))
    return [row for row in rows if row.get("backend") != "tela"
            or (available and pro)
            or (row.get("pro_enabled" if pro else "enabled")
                and (available or row.get("default_target", "").startswith("cloud:")))]


def _annotated_profiles(rows: list[dict[str, Any]], cfg: dict[str, Any]) -> list[dict[str, Any]]:
    discovery = list_compute_targets(cfg)
    features = discovery["features"]
    comfy = {row["mediaScope"]: row["comfyReady"] for row in discovery["targets"]
             if row["kind"] == "local" and "comfyReady" in row}
    return [annotate_profile_availability(
        row, hardware=discovery["localHardware"], tela=discovery["localTela"],
        local_enabled=features["localGpu"], cloud_ready=features["cloudConfigured"],
        comfy_ready=comfy.get("image" if row.get("kind") == "image" else "video", False),
    ) for row in rows]


def _busy_cloud_slots(cfg):
    busy = active_slots()
    for job in list_jobs(limit=None):
        if job.get("status") not in ("queued", "running"):
            continue
        lane = job.get("lane")
        if lane and lane.startswith("cloud:"):
            busy.add(lane.split(":")[1])
        elif not lane:
            target = job.get("compute_target", "auto")
            if target.startswith("cloud:") and target != "cloud:auto":
                busy.add(target.split(":")[1])
            elif target in ("auto", "cloud:auto") and cfg.get("STUDIO_EDITION", "friend") == "friend":
                busy.update(name for name, _ in AUTODL_MANAGER.configured_slots(cfg))
    return busy


class H3Handler(BaseHTTPRequestHandler):
    server_version = "H3Engine/1.0"

    def log_message(self, fmt: str, *args: Any) -> None:
        sys.stderr.write(f"[h3-engine] {self.address_string()} - {fmt % args}\n")

    def _send_cors_headers(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _send_json(self, data: Any, status: int = 200) -> None:
        raw = json.dumps(data, ensure_ascii=False, indent=2).encode("utf-8")
        self.send_response(status)
        self._send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self) -> None:
        self.send_response(HTTPStatus.NO_CONTENT)
        self._send_cors_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _read_json_body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        if length == 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        query = urllib.parse.parse_qs(parsed.query)

        if path == "/":
            html = WEB_INDEX.read_bytes()
            self.send_response(200)
            self._send_cors_headers()
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(html)))
            self.end_headers()
            self.wfile.write(html)
            return

        if path == "/api/health":
            cfg = load_engine_config()
            refresh_cloud = query.get("refresh", ["0"])[0] == "1"
            discovery = list_compute_targets(cfg, probe=refresh_cloud, active_lanes=active_lanes())
            cloud_status = AUTODL_MANAGER.get_public_status(cfg, refresh=refresh_cloud)
            self._send_json({
                "ok": True,
                "engine": "h3-engine",
                "port": cfg["port"],
                "edition": cfg.get("STUDIO_EDITION", "friend"),
                "execution_mode": "hybrid" if discovery["features"]["localGpu"] else "remote_http",
                "features": discovery["features"],
                "localHardware": discovery["localHardware"],
                "localTela": discovery["localTela"],
                "targets": discovery["targets"],
                "remote_http": endpoint_status(cfg),
                "autodl": cloud_status,
            })
            return

        if path == "/api/cloud/status":
            cfg = load_engine_config()
            refresh_cloud = query.get("refresh", ["0"])[0] == "1"
            self._send_json(AUTODL_MANAGER.get_public_status(cfg, refresh=refresh_cloud))
            return

        if path == "/api/targets":
            self._send_json(list_compute_targets(load_engine_config(), probe=query.get("probe") == ["1"], active_lanes=active_lanes()))
            return

        if self._workflow_route(path):
            return

        if path == "/api/profiles":
            cfg = load_engine_config()
            profiles = list_profiles(include_disabled=True if query.get("scope") == ["all"] else None)
            self._send_json({"profiles": _annotated_profiles(_visible_workflows(profiles, cfg), cfg)})
            return

        if path == "/api/batches":
            self._send_json({"batches": list_batches()})
            return

        if path.startswith("/api/batches/"):
            batch_id = path.split("/")[3]
            rec = get_batch(batch_id)
            if not rec:
                self._send_json({"error": f"批次不存在: {batch_id}"}, status=404)
                return
            # Strip heavy ComfyUI graph unless explicitly requested (?include_graph=1)
            include_graph = query.get("include_graph", ["0"])[0] == "1"
            out = dict(rec)
            if not include_graph:
                out["shots"] = [{k: v for k, v in s.items() if k != "graph"} for s in rec["shots"]]
            self._send_json(out)
            return

        if path == "/api/jobs":
            self._send_json({"jobs": list_jobs()})
            return

        if path.startswith("/api/jobs/"):
            job_id = path.split("/")[3]
            rec = get_job(job_id)
            if not rec:
                self._send_json({"error": f"任务不存在: {job_id}"}, status=404)
                return
            self._send_json(rec)
            return

        if path == "/api/image":
            raw_path = (query.get("path") or [""])[0]
            if not raw_path:
                self._send_json({"error": "missing path"}, status=400)
                return
            target = Path(raw_path)
            if not target.is_file() or not is_registered_preview_path(target):
                self._send_json({"error": "forbidden or missing preview asset"}, status=403)
                return
            mime, _ = mimetypes.guess_type(str(target))
            data = target.read_bytes()
            self.send_response(200)
            self._send_cors_headers()
            self.send_header("Content-Type", mime or "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        self._send_json({"error": f"Not found: {path}"}, status=404)

    def _workflow_route(self, path, body=None):
        parts = urllib.parse.unquote(path).strip("/").split("/")
        if parts[:2] != ["api", "workflows"]:
            return False
        method = self.command
        tail = parts[2:]
        cfg = load_engine_config()
        try:
            if body is not None and not isinstance(body, dict):
                raise ValueError("请求体必须为对象")
            if method == "GET" and not tail:
                rows = _visible_workflows(workflows.list_workflows(), cfg)
                result = {"ok": True, "edition": cfg.get("STUDIO_EDITION", "friend"),
                          "workflows": _annotated_profiles(rows, cfg)}
            elif method == "GET" and len(tail) == 1:
                workflow = workflows.get_workflow(tail[0])
                if not _visible_workflows([workflow["workflow"]], cfg):
                    raise FileNotFoundError()
                result = {"ok": True, **workflow}
            elif method == "POST" and (tail == ["preflight-all"] or len(tail) == 2 and tail[1] == "preflight"):
                ids = []
                draft_graph = body.get("graph") if isinstance(body.get("graph"), dict) else None
                draft_manifest = body.get("manifest") if isinstance(body.get("manifest"), dict) else None
                if len(tail) == 2:
                    existing = workflows.get_workflow(tail[0])
                    ids.append(tail[0])
                    if draft_graph is not None and draft_manifest is None:
                        draft_manifest = existing.get("manifest")
                result = run_preflight(ids, include_all=bool(body.get("include_disabled")), cfg=cfg,
                                       target=body.get("target"), explicit_url=body.get("url"),
                                       draft_graph=draft_graph, draft_manifest=draft_manifest)
                for item in result.get("results") or []:
                    item.setdefault("id", item.get("target"))
                    item.setdefault("reachable", result.get("reachable", False))
                    item.setdefault("maskedHost", result.get("maskedHost", ""))
                if len(tail) == 2:
                    first = (result.get("results") or [{}])[0]
                    result.update(
                        id=tail[0],
                        target=body.get("target") or tail[0],
                        missing_nodes=first.get("missing_nodes", []),
                        missing_models=first.get("missing_models", []),
                        invalid_enums=first.get("invalid_enums", []),
                        missing_required_inputs=first.get("missing_required_inputs", []),
                    )
            elif (method == "POST" and not tail) or (method in ("PUT", "DELETE") and len(tail) == 1):
                origin = (self.headers.get("Origin") or "").strip()
                if origin:
                    origin_host = urllib.parse.urlparse(origin).hostname or ""
                    if origin_host not in ("127.0.0.1", "localhost", "::1"):
                        self._send_json({"error": "禁止非本机来源修改工作流"}, 403)
                        return True
                if cfg.get("STUDIO_EDITION") != "pro":
                    self._send_json({"error": "编辑工作流需要专业版"}, 403)
                    return True
                if method == "POST":
                    result = {"ok": True, **workflows.create_workflow(body)}
                elif method == "PUT":
                    result = {"ok": True, **workflows.update_workflow(tail[0], body)}
                else:
                    result = workflows.delete_workflow(tail[0])
            else:
                self._send_json({"error": "未知工作流路由"}, 404)
                return True
            if "workflow" in result:
                result["workflow"] = _annotated_profiles([result["workflow"]], cfg)[0]
            self._send_json(result, 201 if method == "POST" and not tail else 200)
        except FileNotFoundError:
            self._send_json({"error": "工作流不存在"}, 404)
        except ConflictError as exc:
            self._send_json({"error": str(exc)}, 409)
        except (ValueError, KeyError, TypeError, AttributeError) as exc:
            self._send_json({"error": str(exc)}, 422)
        except RuntimeError as exc:
            self._send_json({"error": str(exc)}, 502)
        return True

    def do_PUT(self):
        try:
            body = self._read_json_body()
        except ValueError:
            self._send_json({"error": "无效 JSON"}, 422)
            return
        if not self._workflow_route(urllib.parse.urlparse(self.path).path, body):
            self._send_json({"error": "未知路由"}, 404)

    def do_DELETE(self):
        if not self._workflow_route(urllib.parse.urlparse(self.path).path):
            self._send_json({"error": "未知路由"}, 404)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path.rstrip("/")

        try:
            body = self._read_json_body()
        except Exception as exc:
            self._send_json({"error": f"JSON 解析失败: {exc}"}, status=400)
            return

        if self._workflow_route(path, body):
            return

        if path == "/api/profiles/reload":
            cfg = load_engine_config()
            self._send_json({"ok": True, "profiles": _annotated_profiles(_visible_workflows(list_profiles(), cfg), cfg)})
            return

        if path == "/api/cloud/wake":
            cfg = load_engine_config()
            if not AUTODL_MANAGER.is_configured(cfg):
                self._send_json({"ok": False, "error": "尚未配置 AutoDL Token 或实例 ID"}, status=400)
                return
            try:
                st = AUTODL_MANAGER.start_wake_async(cfg, slot=body.get("slot"))
            except ValueError as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=422)
                return
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=500)
                return
            self._send_json({"ok": True, "cloud": st}, status=202)
            return

        if path == "/api/cloud/sleep":
            cfg = load_engine_config()
            if not AUTODL_MANAGER.is_configured(cfg):
                self._send_json({"ok": False, "error": "尚未配置 AutoDL Token 或实例 ID"}, status=400)
                return
            try:
                st = AUTODL_MANAGER.power_off_now(
                    cfg,
                    slot=body.get("slot"),
                    active_slots_fn=lambda: _busy_cloud_slots(cfg),
                    has_active_jobs_fn=lambda: any(
                        j.get("status") in ("queued", "running") for j in list_jobs(limit=None)
                    ),
                )
            except ValueError as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=422)
                return
            except ConflictError as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=HTTPStatus.CONFLICT)
                return
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=502)
                return
            self._send_json({"ok": True, "cloud": st}, status=200)
            return

        if path == "/api/compile":
            try:
                compiled = compile_batch(body)
            except CompileError as exc:
                self._send_json({"ok": False, "errors": exc.errors}, status=422)
                return
            batch = create_batch(compiled)
            cfg = load_engine_config()
            review_url = f"http://{cfg['host']}:{cfg['port']}/?batch={batch['batch_id']}"
            summary_shots = [
                {
                    "shot_id": s["shot_id"],
                    "profile": s["profile"],
                    "backend": s["backend"],
                    "resolution": f"{s['width']}x{s['height']}",
                    "frames": s["frames"],
                    "actual_duration_sec": s["actual_duration_sec"],
                    "seed": s["seed"],
                    "compile_hash": s["compile_hash"],
                    "refs_count": len(s["input_files"]),
                    "warnings": s["warnings"],
                }
                for s in batch["shots"]
            ]
            self._send_json({
                "ok": True,
                "batch_id": batch["batch_id"],
                "status": batch["status"],
                "review_url": review_url,
                "shots": summary_shots,
            }, status=201)
            return

        if path == "/api/upscale":
            spec = {
                "project_id": body.get("project_id") or "upscale",
                "shot_id": body.get("shot_id") or f"{Path(str(body.get('input_video', 'clip'))).stem}_2k",
                "profile": "relayvsr_2k" if body.get("backend") == "remote_http" else "tela_upscale_relayvsr_2x",
                "compute_target": body.get("compute_target") or "auto",
                "aspect": body.get("aspect") or "16:9",
                "input_video": body.get("input_video"),
                "output_dir": body.get("output_dir") or str(Path(str(body.get("input_video", "."))).parent),
                "backend": body.get("backend") or "tela",
            }
            try:
                compiled = compile_batch(spec)
            except CompileError as exc:
                self._send_json({"ok": False, "errors": exc.errors}, status=422)
                return
            batch = create_batch(compiled)
            if body.get("auto_approve"):
                batch = set_batch_status(batch["batch_id"], "approved", "upscale auto_approve")
                job = create_job(batch)
                enqueue_job(job["job_id"])
                self._send_json({"ok": True, "batch_id": batch["batch_id"], "job_id": job["job_id"], "status": "queued"}, status=202)
                return
            cfg = load_engine_config()
            self._send_json({
                "ok": True,
                "batch_id": batch["batch_id"],
                "status": "compiled",
                "review_url": f"http://{cfg['host']}:{cfg['port']}/?batch={batch['batch_id']}",
            }, status=201)
            return

        parts = path.split("/")
        # /api/batches/<id>/<action>
        if len(parts) == 5 and parts[1] == "api" and parts[2] == "batches":
            batch_id, action = parts[3], parts[4]
            rec = get_batch(batch_id)
            if not rec:
                self._send_json({"error": f"批次不存在: {batch_id}"}, status=404)
                return
            if action == "approve":
                updated = set_batch_status(batch_id, "approved", str(body.get("note") or ""))
                self._send_json({"ok": True, "batch_id": batch_id, "status": updated["status"]})
                return
            if action == "reject":
                updated = set_batch_status(batch_id, "rejected", str(body.get("note") or ""))
                self._send_json({"ok": True, "batch_id": batch_id, "status": updated["status"]})
                return
            if action == "run":
                if rec["status"] != "approved":
                    self._send_json({
                        "ok": False,
                        "error": f"开拍审核硬门禁拦截：批次 '{batch_id}' 当前状态为 '{rec['status']}'，必须在审核台批准(approved)后才允许执行。",
                    }, status=HTTPStatus.CONFLICT)
                    return
                job = create_job(rec)
                enqueue_job(job["job_id"])
                self._send_json({
                    "ok": True,
                    "job_id": job["job_id"],
                    "batch_id": batch_id,
                    "status": job["status"],
                }, status=202)
                return

        self._send_json({"error": f"Not found: {path}"}, status=404)


def run_server(host: str | None = None, port: int | None = None) -> None:
    cfg = load_engine_config()
    bind_host = host or cfg.get("host", "127.0.0.1")
    bind_port = int(port or cfg.get("port", 18199))
    ensure_worker()
    srv = ThreadingHTTPServer((bind_host, bind_port), H3Handler)
    print(f"[h3-engine] listening on http://{bind_host}:{bind_port}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    configure_console()
    run_server()
