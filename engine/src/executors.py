"""File-backed job state with restart recovery at the prompt submission boundary."""
import queue
import threading
import time

from engine_settings import load_engine_config
from remote_http_runner import SubmissionUncertain, collect, submit
from review_store import get_batch, get_job, list_jobs, update_job

_QUEUE = queue.Queue()
_LOCK = threading.Lock()
_started = False


def run_job(job_id):
    job = get_job(job_id)
    if not job or job["status"] not in ("queued", "running"):
        return
    try:
        batch = get_batch(job["batch_id"])
        cfg = load_engine_config()
        update_job(job_id, {"status": "running"})
        results = job["results"]
        binding = job.get("remote")
        for index in range(len(results), len(batch["shots"])):
            shot = batch["shots"][index]
            update_job(job_id, {"current_shot": shot["shot_id"]})
            start = time.monotonic()
            if binding and binding["phase"] == "submitting":
                raise SubmissionUncertain()
            if not binding:
                binding = submit(shot, cfg, lambda state: update_job(job_id, {"remote": state}))
            receipt = collect(shot, cfg, binding)
            receipt["elapsed_sec"] = round(time.monotonic() - start, 1)
            results.append(receipt)
            update_job(job_id, {"completed_shots": index + 1, "results": results, "remote": None})
            binding = None
        update_job(job_id, {"status": "done", "current_shot": None})
    except SubmissionUncertain as exc:
        update_job(job_id, {"status": "submission_uncertain", "error": str(exc)})
    except Exception as exc:
        update_job(job_id, {"status": "failed", "error": str(exc)})


def _worker():
    while True:
        job_id = _QUEUE.get()
        try:
            run_job(job_id)
        finally:
            _QUEUE.task_done()


def ensure_worker():
    global _started
    with _LOCK:
        if _started:
            return
        for job in reversed(list_jobs(limit=None)):
            if job["status"] in ("queued", "running"):
                _QUEUE.put(job["job_id"])
        threading.Thread(target=_worker, name="h3-remote-worker", daemon=True).start()
        _started = True


def enqueue_job(job_id):
    ensure_worker()
    _QUEUE.put(job_id)

