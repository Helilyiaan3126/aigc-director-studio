import copy
import json
import socket
import sys
import tempfile
import threading
import unittest
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor
from email import policy
from email.parser import BytesParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

import compiler
import engine_settings
import executors
import remote_http_runner as remote
import review_store
import server


class ComfyMock(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, data, status=200):
        raw = data if isinstance(data, bytes) else json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def record(self):
        path = urlsplit(self.path).path
        self.server.calls.append((self.command, path, dict(self.headers)))
        return path

    def do_POST(self):
        path = self.record()
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if path == "/upload/image":
            message = BytesParser(policy=policy.default).parsebytes(
                ("Content-Type: " + self.headers["Content-Type"] + "\r\n\r\n").encode() + body)
            fields = {part.get_param("name", header="Content-Disposition"): part for part in message.iter_parts()}
            folder = fields["subfolder"].get_payload(decode=True).decode("utf-8")
            name = fields["image"].get_filename()
            folder_out = folder + "/返回目录"
            name_out = "返回_" + name
            self.server.uploads.append((folder, name, fields["image"].get_payload(decode=True)))
            if len(self.server.uploads) == self.server.fail_upload:
                return self.respond({}, 503)
            return self.respond(dict(subfolder=folder_out, name=name_out))
        if path == "/prompt":
            prompt_id = uuid.uuid4().hex
            self.server.graphs[prompt_id] = json.loads(body)["prompt"]
            if self.server.drop_response:
                self.close_connection = True
                self.connection.shutdown(socket.SHUT_RDWR)
                return
            return self.respond({"prompt_id": prompt_id})
        self.respond({}, 404)

    def do_GET(self):
        path = self.record()
        if path.startswith("/history/"):
            pid = path.split("/")[-1]
            if pid not in self.server.graphs:
                return self.respond({}, 404)
            if self.server.on_history:
                self.server.on_history(pid)
            if self.server.history_status:
                code = self.server.history_status.pop(0)
                return self.respond({}, code)
            if self.server.video:
                return self.respond({pid: {"status": {"completed": True}, "outputs": {"14": {
                    "videos": [{"filename": "成片.mp4", "type": "output", "subfolder": "成品"}]}}}})
            return self.respond({pid: {"status": {"completed": True},
                                       "outputs": {"9": {"images": [{"filename": "成图.png",
                                                                     "subfolder": "成品", "type": "output"}]}}}})
        if path == "/view":
            if self.server.video and parse_qs(urlsplit(self.path).query).get("filename") == ["成片.mp4"]:
                return self.respond(b"mock-video-output")
            if parse_qs(urlsplit(self.path).query) != {"filename": ["成图.png"], "type": ["output"], "subfolder": ["成品"]}:
                return self.respond({}, 400)
            return self.respond(b"mock-image-output")
        self.respond({}, 404)


class RemoteTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=ROOT)
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for name in ("甲", "乙"):
            directory = self.root / name
            directory.mkdir()
            (directory / "角色_一一.png").write_bytes(name.encode("utf-8"))
        self.cfg = {"poll_interval": 0.001, "job_timeout": 5}
        for key in ("JOBS_DIR", "BATCHES_DIR"):
            ctx = patch.object(review_store, key, self.root / key)
            ctx.start()
            self.addCleanup(ctx.stop)

    def endpoint(self, slot):
        srv = ThreadingHTTPServer(("127.0.0.1", 0), ComfyMock)
        srv.calls, srv.uploads, srv.graphs = [], [], {}
        srv.video = False
        srv.history_status, srv.on_history = [], None
        srv.fail_upload, srv.drop_response = None, False
        self.cfg[f"REMOTE_COMFY_{slot.upper()}_URL"] = f"http://127.0.0.1:{srv.server_port}"
        threading.Thread(target=lambda: srv.serve_forever(poll_interval=0.01), daemon=True).start()
        self.addCleanup(lambda: (srv.shutdown(), srv.server_close()))
        return srv

    def shot(self, name="甲", second=False):
        refs = {"image1": str(self.root / name / "角色_一一.png")}
        if second:
            refs["image2"] = str(self.root / "乙" / "角色_一一.png")
        return compiler.compile_shot({"project_id": "测试", "shot_id": name, "output_dir": str(self.root / name),
                                      "profile": "h3_image_edit", "refs": refs, "prompt_zh": "转身"})

    def run_job(self, shot):
        batch = review_store.create_batch(dict(project_id="测试", title="测试", shots=[shot], shot_count=1))
        job = review_store.create_job(batch)
        with patch.object(executors, "load_engine_config", return_value=self.cfg):
            executors.run_job(job["job_id"])
        return review_store.get_job(job["job_id"])

    def test_concurrent_chinese_uploads_and_route_whitelist(self):
        srv = self.endpoint("primary")
        shots = [self.shot(name) for name in ("甲", "乙")]
        originals = copy.deepcopy(shots)

        def execute(shot):
            return remote.collect(shot, self.cfg, remote.submit(shot, self.cfg, lambda _: None))

        with ThreadPoolExecutor(max_workers=2) as pool:
            receipts = list(pool.map(execute, shots))
        self.assertEqual(shots, originals)
        self.assertEqual(len({row[0] for row in srv.uploads}), 2)
        for shot, receipt in zip(shots, receipts):
            folder = receipt["upload_subfolder"]
            self.assertRegex(folder, r"^aigc_job_\d+_[0-9a-f]{8}$")
            self.assertIn((folder, "角色_一一.png", shot["shot_id"].encode("utf-8")), srv.uploads)
            self.assertEqual(srv.graphs[receipt["prompt_id"]]["40"]["inputs"]["image"],
                             folder + "/返回目录/返回_角色_一一.png")
            self.assertEqual(Path(receipt["image_path"]).read_bytes(), b"mock-image-output")
        self.assertEqual({(method, "/history/id" if path.startswith("/history/") else path)
                          for method, path, _ in srv.calls},
                         {("POST", "/upload/image"), ("POST", "/prompt"), ("GET", "/history/id"), ("GET", "/view")})
        self.assertTrue(all("Authorization" not in h for _, _, h in srv.calls))

    def test_partial_upload_failure_reuploads_every_asset(self):
        primary = self.endpoint("primary")
        backup = self.endpoint("backup")
        primary.fail_upload = 2
        job = self.run_job(self.shot(second=True))
        self.assertEqual(job["status"], "done", job["error"])
        self.assertEqual([x[2] for x in primary.uploads], [x[2] for x in backup.uploads])
        self.assertEqual(len(backup.uploads), 2)
        self.assertNotEqual(primary.uploads[0][0], backup.uploads[0][0])
        self.assertFalse(primary.graphs)
        self.assertEqual(job["results"][0]["endpoint_slot"], "backup")

    def test_primary_refuses_connection(self):
        with socket.socket() as inactive:
            inactive.bind(("127.0.0.1", 0))
            self.cfg["REMOTE_COMFY_PRIMARY_URL"] = f"http://127.0.0.1:{inactive.getsockname()[1]}"
            backup = self.endpoint("backup")
            job = self.run_job(self.shot())
        self.assertEqual(job["status"], "done", job["error"])
        self.assertEqual(len(backup.uploads), 1)
        self.assertEqual(len(backup.graphs), 1)

    def test_binding_persisted_before_poll_and_never_switched(self):
        primary = self.endpoint("primary")
        backup = self.endpoint("backup")
        self.cfg.update(REMOTE_COMFY_TOKEN="dummy", REMOTE_COMFY_AUTH_HEADER="X-Test-Token")
        primary.history_status = [502, 200]
        bindings = []
        primary.on_history = lambda pid: bindings.append(review_store.list_jobs()[0]["remote"])
        job = self.run_job(self.shot())
        self.assertEqual(job["status"], "done", job["error"])
        self.assertEqual(len(bindings), 3)
        for state in bindings:
            self.assertEqual(state["endpoint_slot"], "primary")
            self.assertEqual(state["prompt_id"], next(iter(primary.graphs)))
            self.assertEqual(state["base_url"], self.cfg["REMOTE_COMFY_PRIMARY_URL"])
            self.assertEqual(state["upload_subfolder"], primary.uploads[0][0])
        self.assertTrue(all(h.get("X-Test-Token") == "dummy" for _, _, h in primary.calls))
        self.assertEqual(len(primary.graphs), 1)
        self.assertEqual(backup.calls, [])

    def test_response_lost_is_terminal_and_single_submission(self):
        primary = self.endpoint("primary")
        backup = self.endpoint("backup")
        primary.drop_response = True
        job = self.run_job(self.shot())
        self.assertEqual(job["status"], "submission_uncertain")
        self.assertIn("待确认", job["error"])
        executors.run_job(job["job_id"])
        self.assertEqual(sum(path == "/prompt" for _, path, _ in primary.calls + backup.calls), 1)
        self.assertEqual(backup.calls, [])

    def test_restart_resumes_original_prompt(self):
        primary = self.endpoint("primary")
        shot = self.shot()
        batch = review_store.create_batch(dict(project_id="测试", title="测试", shots=[shot], shot_count=1))
        job_id = review_store.create_job(batch)["job_id"]
        remote.submit(shot, self.cfg, lambda binding: review_store.update_job(job_id, {"status": "running", "remote": binding}))
        self.cfg.pop("REMOTE_COMFY_PRIMARY_URL")
        backup = self.endpoint("backup")
        with patch.object(executors, "load_engine_config", return_value=self.cfg):
            executors.run_job(job_id)
        self.assertEqual(review_store.get_job(job_id)["status"], "done")
        self.assertEqual(len(primary.graphs), 1)
        self.assertEqual(backup.calls, [])

    def test_configuration_precedence_and_health_redaction(self):
        engine = self.root / "engine"
        engine.mkdir()
        (engine / "engine_config.json").write_text('{"REMOTE_COMFY_PRIMARY_URL":"http://example.test"}', encoding="utf-8")
        (self.root / ".env.local").write_text('REMOTE_COMFY_BACKUP_URL="https://backup.example.test/隐藏"\n'
                                               'REMOTE_COMFY_TOKEN=from-file\nH3_ENGINE_PORT=8484\n', encoding="utf-8")
        with patch.object(engine_settings, "ROOT", engine), patch.dict("os.environ", {"REMOTE_COMFY_TOKEN": "override"}, clear=True):
            cfg = engine_settings.load_engine_config()
        self.assertEqual(cfg["REMOTE_COMFY_TOKEN"], "override")
        self.assertEqual(cfg["port"], 8484)
        self.assertEqual(engine_settings.endpoint_status(cfg),
                         {"primary": {"configured": True, "host": "e***"}, "backup": {"configured": True, "host": "b***"}})

    def test_http_upscale_job_and_health(self):
        backup = self.endpoint("backup")
        backup.video = True
        self.cfg.update(REMOTE_COMFY_TOKEN="test-token", REMOTE_COMFY_PRIMARY_URL="", host="127.0.0.1", port=8199)
        api = ThreadingHTTPServer(("127.0.0.1", 0), server.H3Handler)
        threading.Thread(target=lambda: api.serve_forever(poll_interval=0.01), daemon=True).start()
        self.addCleanup(lambda: (api.shutdown(), api.server_close()))

        def call(path, body=None):
            raw = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
            with urllib.request.urlopen(f"http://127.0.0.1:{api.server_port}" + path, data=raw, timeout=5) as r:
                return json.loads(r.read().decode("utf-8"))

        video = self.root / "参考片.mp4"
        video.write_bytes(b"sample-video")
        with patch.object(server, "load_engine_config", return_value=self.cfg), \
             patch.object(executors, "load_engine_config", return_value=self.cfg), \
             patch.object(server, "enqueue_job", side_effect=executors.run_job):
            health = call("/api/health")
            self.assertEqual(health["remote_http"]["primary"], {"configured": False, "host": ""})
            self.assertNotIn("test-token", json.dumps(health))
            self.assertNotIn(self.cfg["REMOTE_COMFY_BACKUP_URL"], json.dumps(health))
            record = call("/api/upscale", {"input_video": str(video), "output_dir": str(self.root), "auto_approve": True})
            job = call("/api/jobs/" + record["job_id"])
            self.assertEqual(job["status"], "done", job["error"])
            self.assertEqual(call("/api/batches")["batches"][0]["status"], "approved")
            self.assertEqual(call("/api/jobs")["jobs"][0]["job_id"], record["job_id"])
            with urllib.request.urlopen(f"http://127.0.0.1:{api.server_port}/api/image?" +
                                        urllib.parse.urlencode({"path": str(video)})) as response:
                self.assertEqual(response.read(), video.read_bytes())
        receipt = job["results"][0]
        self.assertEqual(Path(receipt["video_path"]).read_bytes(), b"mock-video-output")
        self.assertEqual(receipt["all_videos"], [receipt["video_path"]])
        graph = backup.graphs[receipt["prompt_id"]]
        self.assertEqual(graph["1"]["inputs"]["file"], backup.uploads[0][0] + "/返回目录/返回_参考片.mp4")
        self.assertTrue(all(headers["Authorization"] == "Bearer test-token" for _, _, headers in backup.calls))

    def test_optional_relay_branch_uses_original_video(self):
        spec = {"project_id": "测试", "shot_id": "镜头", "output_dir": str(self.root), "profile": "cloud_u32_1080p",
                "prompt_zh": "转身", "refs": {"image1": str(self.root / "甲" / "角色_一一.png")}}
        graph = compiler.compile_shot(spec)["graph"]
        self.assertEqual(graph["relay_2"]["inputs"]["video"], graph["30"]["inputs"]["video"])
        self.assertEqual(graph["relay_12"]["inputs"]["width"], 2560)
        self.assertEqual(graph["relay_14"]["class_type"], "SaveVideo")
        self.assertNotIn("relay_14", compiler.compile_shot(dict(spec, upscale_2k=False))["graph"])

    def test_profile_files_are_portable(self):
        files = sorted((ROOT / "profiles").glob("*"))
        self.assertEqual(len(files), 32)
        for f in files:
            text = f.read_text(encoding="utf-8")
            self.assertNotRegex(text.lower(), r"(?:[a-z]:[/\\]|https?://|/root/|/home/|/content/|autodl[_]token)")
            obj = json.loads(text)
            if f.name.endswith(".profile.json"):
                self.assertEqual(obj["backend"], "remote_http")
                self.assertIn(obj["kind"], ("image", "video", "upscale"))

