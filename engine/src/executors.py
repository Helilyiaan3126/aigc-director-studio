"""Schedule shots independently per GPU and recover submitted prompts on restart."""
import tela_runner
import threading
import time
from contextlib import contextmanager

from autodl_power import AUTODL_MANAGER, NoCapacity, probe_comfy_queue_busy
from compute_targets import cloud_slots, local_gpu_enabled, local_url, resolve_target_chain, static_url
from engine_settings import load_engine_config
from comfy_progress import Progress
from compiler import load_profiles
from remote_http_runner import BeforeSubmission, SubmissionUncertain, collect, submit
from review_store import get_batch, get_job, list_jobs, update_job

_LOCK = threading.RLock()
_CHANGED = threading.Condition(_LOCK)
_ACTIVE_LANES = set()
_RUNNING_JOBS = set()
_LAST_PROFILE = {}
_LAST_LOCAL_LANE = None
_LAST_TELA_URL = ""
_started = False


def active_lanes():
    with _LOCK:
        return set(_ACTIVE_LANES)


def active_slots():
    return {lane.split(":")[1] for lane in active_lanes() if lane.startswith("cloud:")}


def _candidates(target, cfg, active):
    if target != "cloud:auto":
        return [target]
    parallel = cfg.get("AUTODL_CONCURRENCY_MODE") == "parallel"
    names = cloud_slots(cfg, include_manual=False)
    managed = []
    if AUTODL_MANAGER.is_configured(cfg):
        managed = AUTODL_MANAGER.candidates(cfg, {s.split(":")[1] for s in active if s.startswith("cloud:")}, parallel)
    static = [n for n in names if n not in managed]
    if parallel:
        static.sort(key=lambda n: bool(probe_comfy_queue_busy(static_url(cfg, n), cfg)))
    return ["cloud:" + n for n in managed + static]


def _lane_free(lane, snapshot, cfg):
    if lane in snapshot:
        return False
    if lane.startswith("local:") and cfg.get("LOCAL_GPU_SHARED", True):
        return not any(active.startswith("local:") for active in snapshot)
    return True


@contextmanager
def _reserve(targets, cfg, failures):
    targets = [targets] if isinstance(targets, str) else targets
    while True:
        snapshot = active_lanes()
        for target in targets:
            if target in failures:
                continue
            lanes = [lane for lane in _candidates(target, cfg, snapshot) if lane not in failures]
            if lanes:
                break
        else:
            details = "；".join(f"{lane}：{reason}" for lane, reason in failures.items())
            hint = "；可手动切至本机显卡执行" if local_gpu_enabled(cfg) and not any(
                lane.startswith("local:") for lane in failures) else ""
            raise BeforeSubmission(f"没有可用的计算槽位。{details}{hint}")
        with _CHANGED:
            if snapshot != _ACTIVE_LANES:
                continue
            if cfg.get("AUTODL_CONCURRENCY_MODE") != "parallel" or target != "cloud:auto":
                lanes = lanes[:1]
            lane = next((l for l in lanes if _lane_free(l, snapshot, cfg)), None)
            if lane:
                _ACTIVE_LANES.add(lane)
                break
            _CHANGED.wait()
    try:
        yield lane
    finally:
        with _CHANGED:
            _ACTIVE_LANES.remove(lane)
            _CHANGED.notify_all()


def _free_local_endpoint(url, cfg):
    if not url:
        return
    try:
        from remote_http_runner import request
        import json as _json
        payload = _json.dumps({"unload_models": True, "free_memory": True}).encode("utf-8")
        with request(dict(cfg, REMOTE_COMFY_TOKEN=""), url, "POST", "/free", payload, "application/json", length=len(payload)):
            pass
    except Exception:
        pass


def _execute(job_id, shot, cfg, binding):
    global _LAST_LOCAL_LANE, _LAST_TELA_URL
    started = (binding or {}).get("progress_started", time.time())

    def report(state):
        update_job(job_id, {"progress": dict(state, elapsed_sec=round(max(0, time.time() - started), 1))})
    if "backend" not in shot or "target_chain" not in shot and not binding:
        profiles = load_profiles(include_disabled=True, edition=cfg.get("STUDIO_EDITION", "friend"))
        profile = profiles.get(shot.get("profile"), {})
        shot = {**profile, **shot}
    if binding:
        slot = binding["endpoint_slot"]
        targets = [slot if binding.get("is_local") else "cloud:" + slot]
    else:
        targets = resolve_target_chain(shot, shot, cfg)
    failures = {}
    while True:
        with _reserve(targets, cfg, failures) as lane:
            local = lane.startswith("local:")
            slot = lane if local else lane.split(":")[1]
            remote_tela = not local and (shot.get("backend") == "tela" or (binding or {}).get("backend") == "tela")
            managed = not local and cfg.get("AUTODL_TOKEN") and slot in dict(AUTODL_MANAGER.configured_slots(cfg))
            update_job(job_id, {"lane": lane, "compute_target": shot.get("compute_target", "auto")})
            lane_shot = shot
            submitted = bool(binding)
            success = False
            try:
                if binding and binding["phase"] == "submitting":
                    raise SubmissionUncertain()
                if managed and not binding:
                    waking = Progress(report, started)
                    try:
                        _, url = AUTODL_MANAGER.ensure_ready(cfg, slot=slot, progress_cb=lambda msg: waking.emit(
                            "waking_gpu", 1, message=msg))
                    except NoCapacity:
                        raise
                    except (RuntimeError, TimeoutError) as exc:
                        raise BeforeSubmission(str(exc)) from exc
                else:
                    url = local_url(cfg, lane) if local else static_url(cfg, slot)
                if managed:
                    if binding:
                        AUTODL_MANAGER.restore_binding(cfg, slot, binding["base_url"])
                    AUTODL_MANAGER.on_job_started(slot)
                if not binding:
                    previous = _LAST_PROFILE.get(lane)
                    if local and cfg.get("LOCAL_GPU_SHARED", True) and _LAST_LOCAL_LANE and _LAST_LOCAL_LANE != lane:
                        if _LAST_LOCAL_LANE == "local:tela":
                            if _LAST_TELA_URL:
                                try:
                                    tela_runner.free_vram(_LAST_TELA_URL, cfg)
                                except ConnectionRefusedError:
                                    pass  # The previous daemon has already exited.
                        else:
                            _free_local_endpoint(local_url(cfg, _LAST_LOCAL_LANE), cfg)
                    if lane == "local:tela":
                        _LAST_LOCAL_LANE = lane
                        _LAST_TELA_URL = url if cfg.get("TELA_EXEC_MODE", "serve") == "serve" else ""
                        return tela_runner.execute(shot, cfg, progress_cb=lambda msg: report(
                            {"stage": "rendering", "message": msg}))
                    def persist(state):
                        update_job(job_id, {"remote": state})

                    if remote_tela:
                        binding = tela_runner.submit_remote(shot, cfg, persist, target_slot=slot,
                                                            target_url=url, progress_cb=report)
                    else:
                        if lane == "local:video" and shot.get("local_tiled_vae"):
                            graph = shot["graph"].copy()
                            for node_id, node in graph.items():
                                if node["class_type"] == "VAEDecode":
                                    graph[node_id] = dict(node, class_type="VAEDecodeTiled", inputs=dict(
                                        node["inputs"], tile_size=512, overlap=64, temporal_size=64, temporal_overlap=8))
                            lane_shot = dict(shot, graph=graph, tiled_vae=True)
                        binding = submit(lane_shot, cfg, persist, target_slot=slot, target_url=url, is_local=local,
                                         progress_cb=report, free_before_submit=local and previous is not None
                                         and previous != shot["profile"])
                    if local:
                        _LAST_PROFILE[lane] = shot["profile"]
                        _LAST_LOCAL_LANE = lane
                collector = tela_runner.collect_remote if remote_tela else collect
                submitted = True
                receipt = collector(lane_shot, cfg, binding, progress_cb=report)
                success = True
                return receipt
            except SubmissionUncertain:
                submitted = True
                raise
            except (BeforeSubmission, NoCapacity) as exc:
                if binding:
                    raise
                failures[lane] = str(exc)
            finally:
                if managed:
                    AUTODL_MANAGER.on_job_finished(success, slot, submitted=submitted)


def run_job(job_id):
    with _LOCK:
        if job_id in _RUNNING_JOBS:
            return
        _RUNNING_JOBS.add(job_id)
    try:
        job = get_job(job_id)
        if not job or job["status"] not in ("queued", "running"):
            return
        cfg = load_engine_config()
        results = job["results"]
        binding = job.get("remote")
        shots = get_batch(job["batch_id"])["shots"]
        for shot in shots[len(results):]:
            update_job(job_id, {"status": "running", "current_shot": shot["shot_id"]})
            start = time.monotonic()
            receipt = _execute(job_id, shot, cfg, binding)
            receipt["elapsed_sec"] = round(time.monotonic() - start, 1)
            results.append(receipt)
            update_job(job_id, {"completed_shots": len(results), "results": results, "remote": None})
            binding = None
        update_job(job_id, {"status": "done", "current_shot": None})
    except SubmissionUncertain as exc:
        update_job(job_id, {"status": "submission_uncertain", "error": str(exc)})
    except Exception as exc:
        update_job(job_id, {"status": "failed", "error": str(exc)})
    finally:
        with _LOCK:
            _RUNNING_JOBS.discard(job_id)


def _idle_watchdog():
    while True:
        time.sleep(30)
        try:
            AUTODL_MANAGER.check_idle_shutdown(load_engine_config(), has_active_jobs_fn=lambda: bool(active_slots()),
                                               active_slots_fn=active_slots)
        except Exception:
            continue


def _start(job_id):
    threading.Thread(target=run_job, args=(job_id,), daemon=True).start()


def ensure_worker():
    global _started
    with _LOCK:
        if _started:
            return
        for job in reversed(list_jobs(limit=None)):
            if job["status"] in ("queued", "running"):
                _start(job["job_id"])
        threading.Thread(target=_idle_watchdog, name="h3-autodl-idle-watchdog", daemon=True).start()
        _started = True


def enqueue_job(job_id):
    ensure_worker()
    _start(job_id)
