"""File-backed job state with restart recovery at the prompt submission boundary."""
import queue
import threading
import time

from autodl_power import AUTODL_MANAGER
from engine_settings import load_engine_config
from remote_http_runner import SubmissionUncertain, collect, submit
from review_store import get_batch, get_job, list_jobs, update_job

_QUEUE = queue.Queue()
_LOCK = threading.Lock()
_started = False


def _has_local_active_jobs() -> bool:
    return any(j.get("status") in ("queued", "running") for j in list_jobs(limit=None))


def run_job(job_id):
    job = get_job(job_id)
    if not job or job["status"] not in ("queued", "running"):
        return
    cfg = load_engine_config()
    autodl_enabled = AUTODL_MANAGER.is_configured(cfg)
    try:
        batch = get_batch(job["batch_id"])
        update_job(job_id, {"status": "running"})
        if autodl_enabled:
            AUTODL_MANAGER.on_job_started()
        results = job["results"]
        binding = job.get("remote")
        for index in range(len(results), len(batch["shots"])):
            shot = batch["shots"][index]
            update_job(job_id, {"current_shot": shot["shot_id"]})
            start = time.monotonic()
            if binding and binding["phase"] == "submitting":
                raise SubmissionUncertain()
            effective_cfg = dict(cfg)
            if not binding and autodl_enabled:
                slot, live_url = AUTODL_MANAGER.ensure_ready(
                    cfg,
                    progress_cb=lambda msg: update_job(
                        job_id, {"progress": {"stage": "waking_gpu", "message": msg}}
                    ),
                )
                effective_cfg["REMOTE_COMFY_PRIMARY_URL"] = live_url if slot == "primary" else ""
                effective_cfg["REMOTE_COMFY_BACKUP_URL"] = live_url if slot == "backup" else ""
            if not binding:
                binding = submit(shot, effective_cfg, lambda state: update_job(job_id, {"remote": state}))
            receipt = collect(shot, effective_cfg, binding)
            receipt["elapsed_sec"] = round(time.monotonic() - start, 1)
            results.append(receipt)
            update_job(job_id, {"completed_shots": index + 1, "results": results, "remote": None})
            binding = None
        if autodl_enabled:
            AUTODL_MANAGER.on_job_finished(True)
        update_job(job_id, {"status": "done", "current_shot": None})
    except SubmissionUncertain as exc:
        if autodl_enabled:
            AUTODL_MANAGER.on_job_finished(False)
        update_job(job_id, {"status": "submission_uncertain", "error": str(exc)})
    except Exception as exc:
        if autodl_enabled:
            AUTODL_MANAGER.on_job_finished(False)
        update_job(job_id, {"status": "failed", "error": str(exc)})


def _worker():
    while True:
        job_id = _QUEUE.get()
        try:
            run_job(job_id)
        finally:
            _QUEUE.task_done()


def _idle_watchdog():
    while True:
        time.sleep(30)
        try:
            cfg = load_engine_config()
            if AUTODL_MANAGER.is_configured(cfg):
                AUTODL_MANAGER.check_idle_shutdown(cfg, has_active_jobs_fn=_has_local_active_jobs)
        except Exception:
            pass


def ensure_worker():
    global _started
    with _LOCK:
        if _started:
            return
        for job in reversed(list_jobs(limit=None)):
            if job["status"] in ("queued", "running"):
                _QUEUE.put(job["job_id"])
        threading.Thread(target=_worker, name="h3-remote-worker", daemon=True).start()
        threading.Thread(target=_idle_watchdog, name="h3-autodl-idle-watchdog", daemon=True).start()
        _started = True


def enqueue_job(job_id):
    ensure_worker()
    _QUEUE.put(job_id)

