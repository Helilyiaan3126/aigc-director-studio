import copy
import json
import copy
import socket
import sys
import tempfile
import threading
import unittest
import urllib.error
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

import autodl_power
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

    def test_local_1080p_adapts_only_video_vae_and_persists_receipt(self):
        srv = self.endpoint("primary")
        srv.video = True
        url = self.cfg.pop("REMOTE_COMFY_PRIMARY_URL")
        cfg = dict(self.cfg, FEATURE_LOCAL_GPU=True, LOCAL_COMFY_VIDEO_URL=url)
        shot = compiler.compile_shot(dict(project_id="project", shot_id="s", profile="cloud_u32_1080p",
                                          output_dir=str(self.root), prompt_zh="雨停了", upscale_2k=False,
                                          refs=[str(self.root / "甲" / "角色_一一.png")]))
        original = copy.deepcopy(shot["graph"])
        staged_inputs = {asset["node_id"] for asset in shot["input_files"]}
        with patch.object(executors, "update_job"):
            receipt = executors._execute("local", shot, cfg, None)
        self.assertEqual(receipt["endpoint_slot"], "local:video")
        self.assertIs(json.loads(Path(receipt["receipt_path"]).read_text("utf8"))["tiled_vae"], True)
        graph = srv.graphs[receipt["prompt_id"]]
        self.assertIn("VAEDecode", [n["class_type"] for n in shot["graph"].values()])
        for key, node in shot["graph"].items():
            if node["class_type"] == "VAEDecode":
                self.assertEqual(graph[key], dict(node, class_type="VAEDecodeTiled", inputs=dict(
                    node["inputs"], tile_size=512, overlap=64, temporal_size=64, temporal_overlap=8)))
            elif key not in staged_inputs:
                self.assertEqual(graph[key], node)
        self.assertEqual(shot["graph"], original)
        with patch.object(executors, "update_job"):
            cloud = executors._execute("cloud", shot, dict(cfg, REMOTE_COMFY_PRIMARY_URL=cfg["LOCAL_COMFY_VIDEO_URL"]), None)
        self.assertNotIn("tiled_vae", cloud)
        for key, node in original.items():
            if key not in staged_inputs:
                self.assertEqual(srv.graphs[cloud["prompt_id"]][key], node)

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
            record = call("/api/upscale", {"backend": "remote_http", "input_video": str(video), "output_dir": str(self.root), "auto_approve": True})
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
        self.assertEqual(len(files), 53)
        for f in files:
            text = f.read_text(encoding="utf-8")
            self.assertNotRegex(text.lower(), r"(?:[a-z]:[/\\]|https?://|/root/|/home/|/content/|autodl[_]token)")
            obj = json.loads(text)
            if f.name.endswith(".profile.json"):
                self.assertEqual(obj["backend"], "tela" if f.name.startswith("tela_") else "remote_http")
                self.assertIn(obj["kind"], ("image", "video", "upscale"))


class AutodlPowerTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=ROOT)
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / "ref.png").write_bytes(b"fake-img")
        for key in ("JOBS_DIR", "BATCHES_DIR"):
            ctx = patch.object(review_store, key, self.root / key)
            ctx.start()
            self.addCleanup(ctx.stop)

    def _start_comfy(self):
        srv = ThreadingHTTPServer(("127.0.0.1", 0), ComfyMock)
        srv.calls, srv.uploads, srv.graphs = [], [], {}
        srv.video = False
        srv.history_status, srv.on_history = [], None
        srv.fail_upload, srv.drop_response = None, False
        threading.Thread(target=lambda: srv.serve_forever(poll_interval=0.01), daemon=True).start()
        self.addCleanup(lambda: (srv.shutdown(), srv.server_close()))
        return srv

    def _shot(self):
        return compiler.compile_shot({
            "project_id": "测试",
            "shot_id": "S01",
            "output_dir": str(self.root / "out"),
            "profile": "h3_image_edit",
            "refs": {"image1": str(self.root / "ref.png")},
            "prompt_zh": "转身",
        })

    def test_autodl_settings_loading_and_redaction(self):
        engine = self.root / "engine"
        engine.mkdir()
        (engine / "engine_config.json").write_text("{}", encoding="utf-8")
        (self.root / ".env.local").write_text(
            'AUTODL_TOKEN="secret-jwt-token-abc"\n'
            'AUTODL_PRIMARY_INSTANCE_UUID="pro-1234567890abcdef"\n'
            'AUTODL_IDLE_SHUTDOWN_MINUTES=25\n',
            encoding="utf-8",
        )
        with patch.object(engine_settings, "ROOT", engine), patch.dict("os.environ", {}, clear=True):
            cfg = engine_settings.load_engine_config()
        self.assertEqual(cfg["AUTODL_TOKEN"], "secret-jwt-token-abc")
        self.assertEqual(cfg["AUTODL_PRIMARY_INSTANCE_UUID"], "pro-1234567890abcdef")
        self.assertEqual(cfg["AUTODL_IDLE_SHUTDOWN_MINUTES"], 25)
        self.assertEqual(cfg["AUTODL_ERROR_HOLD_MAX_MINUTES"], 60)
        with patch.object(engine_settings, "ROOT", engine), patch.dict("os.environ", AUTODL_ERROR_HOLD_MAX_MINUTES="7"):
            self.assertEqual(engine_settings.load_engine_config()["AUTODL_ERROR_HOLD_MAX_MINUTES"], 7)
        self.assertEqual(cfg["AUTODL_API_HOST"], "www.autodl.art")

        class FakeClient:
            def get_status(self, uid):
                return "shutdown"

            def get_snapshot(self, uid):
                return {}

        mgr = autodl_power.AutodlPowerManager(client_factory=lambda t, h: FakeClient())
        pub = mgr.get_public_status(cfg, refresh=True)
        dumped = json.dumps(pub, ensure_ascii=False)
        self.assertTrue(pub["configured"])
        self.assertEqual(pub["phase"], "idle")
        self.assertEqual(pub["maskedInstance"], "pro-1234***")
        self.assertNotIn("secret-jwt-token-abc", dumped)
        self.assertNotIn("pro-1234567890abcdef", dumped)

    def test_job_autowake_backup_fallback_error_hold_and_idle_shutdown(self):
        srv = self._start_comfy()
        live_url = f"http://127.0.0.1:{srv.server_port}"
        clock = [100.0]

        class FakeAutodlClient:
            def __init__(self):
                self.states = {"pro-primary-111": "shutdown", "pro-backup-222": "shutdown"}
                self.power_on_calls = []
                self.power_off_calls = []
                self.out_of_stock_primary = True

            def get_status(self, uid):
                return self.states[uid]

            def get_snapshot(self, uid):
                if self.states[uid] == "running":
                    return {"service_6006_domain": live_url}
                return {}

            def power_on(self, uid):
                self.power_on_calls.append(uid)
                if uid == "pro-primary-111" and self.out_of_stock_primary:
                    return {"code": "InternalError", "msg": "当前算力规格暂无库存"}
                self.states[uid] = "running"
                return {"code": "Success", "msg": ""}

            def power_off(self, uid):
                self.power_off_calls.append(uid)
                self.states[uid] = "shutdown"
                return {"code": "Success", "msg": ""}

        fake_client = FakeAutodlClient()
        queue_busy = [False]
        mgr = autodl_power.AutodlPowerManager(
            client_factory=lambda t, h: fake_client,
            probe_ready_fn=lambda url, cfg: url == live_url,
            probe_queue_busy_fn=lambda url, cfg: queue_busy[0],
            sleep_fn=lambda _: None,
            monotonic_fn=lambda: clock[0],
        )

        cfg = {
            "AUTODL_TOKEN": "tok-test",
            "AUTODL_API_HOST": "www.autodl.art",
            "AUTODL_PRIMARY_INSTANCE_UUID": "pro-primary-111",
            "AUTODL_BACKUP_INSTANCE_UUID": "pro-backup-222",
            "AUTODL_IDLE_SHUTDOWN_MINUTES": 20,
            "poll_interval": 0.001,
            "job_timeout": 5,
        }

        batch = review_store.create_batch({"project_id": "测试", "title": "t", "shots": [self._shot()], "shot_count": 1})
        job = review_store.create_job(batch)
        with patch.object(executors, "AUTODL_MANAGER", mgr), patch.object(executors, "load_engine_config", return_value=cfg):
            executors.run_job(job["job_id"])

        done_job = review_store.get_job(job["job_id"])
        self.assertEqual(done_job["status"], "done", done_job.get("error"))
        self.assertEqual(fake_client.power_on_calls, ["pro-primary-111", "pro-backup-222"])
        st = mgr.get_public_status(cfg)
        self.assertEqual(st["phase"], "ready")
        self.assertEqual(st["activeSlot"], "backup")
        self.assertFalse(st["errorHold"])

        # Advance 21 minutes while remote /queue is still busy -> must NOT shut down
        clock[0] += 21 * 60
        queue_busy[0] = True
        self.assertFalse(mgr.check_idle_shutdown(cfg, has_active_jobs_fn=lambda: False))
        self.assertEqual(fake_client.power_off_calls, [])

        # Once queue is empty and 20 minutes pass -> auto powers off
        queue_busy[0] = False
        clock[0] += 21 * 60
        self.assertTrue(mgr.check_idle_shutdown(cfg, has_active_jobs_fn=lambda: False))
        self.assertEqual(fake_client.power_off_calls, ["pro-backup-222"])
        self.assertEqual(mgr.get_public_status(cfg)["phase"], "idle")

        # Now simulate job error while backup is running -> errorHold=True blocks auto-shutdown
        fake_client.states["pro-backup-222"] = "running"
        srv.drop_response = True
        bad_batch = review_store.create_batch({"project_id": "测试", "title": "t2", "shots": [self._shot()], "shot_count": 1})
        bad_job = review_store.create_job(bad_batch)
        with patch.object(executors, "AUTODL_MANAGER", mgr), patch.object(executors, "load_engine_config", return_value=cfg):
            executors.run_job(bad_job["job_id"])
        self.assertEqual(review_store.get_job(bad_job["job_id"])["status"], "submission_uncertain")
        self.assertTrue(mgr.get_public_status(cfg)["errorHold"])
        clock[0] += 59 * 60
        self.assertFalse(mgr.check_idle_shutdown(cfg, has_active_jobs_fn=lambda: False))
        clock[0] += 60
        self.assertTrue(mgr.check_idle_shutdown(cfg, has_active_jobs_fn=lambda: False))
        self.assertEqual(fake_client.power_off_calls, ["pro-backup-222", "pro-backup-222"])

    def test_cloud_http_endpoints_wake_sleep_conflict_guards(self):
        clock = [500.0]

        class FakeAutodlClient:
            def __init__(self):
                self.status = "shutdown"
                self.power_off_count = 0

            def get_status(self, uid):
                return self.status

            def get_snapshot(self, uid):
                return {"service_6006_domain": "https://mock-6006.example.test"} if self.status == "running" else {}

            def power_on(self, uid):
                self.status = "running"
                return {"code": "Success"}

            def power_off(self, uid):
                self.power_off_count += 1
                self.status = "shutdown"
                return {"code": "Success"}

        fake_client = FakeAutodlClient()
        remote_queue_busy = [True]
        mgr = autodl_power.AutodlPowerManager(
            client_factory=lambda t, h: fake_client,
            probe_ready_fn=lambda url, cfg: True,
            probe_queue_busy_fn=lambda url, cfg: remote_queue_busy[0],
            sleep_fn=lambda _: None,
            monotonic_fn=lambda: clock[0],
        )
        cfg = {
            "host": "127.0.0.1",
            "port": 8199,
            "AUTODL_TOKEN": "tok-http-secret",
            "AUTODL_API_HOST": "www.autodl.art",
            "AUTODL_PRIMARY_INSTANCE_UUID": "pro-http-99999999",
            "AUTODL_IDLE_SHUTDOWN_MINUTES": 20,
        }

        api = ThreadingHTTPServer(("127.0.0.1", 0), server.H3Handler)
        threading.Thread(target=lambda: api.serve_forever(poll_interval=0.01), daemon=True).start()
        self.addCleanup(lambda: (api.shutdown(), api.server_close()))

        def req(method, path, body=None):
            raw = json.dumps(body or {}, ensure_ascii=False).encode("utf-8") if method == "POST" else None
            r = urllib.request.Request(
                f"http://127.0.0.1:{api.server_port}{path}",
                data=raw,
                method=method,
                headers={"Content-Type": "application/json"} if raw is not None else {},
            )
            try:
                with urllib.request.urlopen(r, timeout=5) as resp:
                    return resp.status, json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as err:
                return err.code, json.loads(err.read().decode("utf-8"))

        with patch.object(server, "AUTODL_MANAGER", mgr), patch.object(server, "load_engine_config", return_value=cfg):
            st_code, st_data = req("GET", "/api/cloud/status?refresh=1")
            self.assertEqual(st_code, 200)
            self.assertEqual(st_data["phase"], "idle")
            self.assertNotIn("tok-http-secret", json.dumps(st_data))

            # Synchronous wake via manager then test sleep 409 guard when remote ComfyUI queue is busy
            mgr.ensure_ready(cfg)
            sc1, sd1 = req("POST", "/api/cloud/sleep")
            self.assertEqual(sc1, 409)
            self.assertIn("排队", sd1["error"])
            self.assertEqual(fake_client.power_off_count, 0)

            # Local active job also blocks sleep with 409
            remote_queue_busy[0] = False
            b = review_store.create_batch({"project_id": "测试", "title": "t", "shots": [self._shot()], "shot_count": 1})
            j = review_store.create_job(b)
            sc2, sd2 = req("POST", "/api/cloud/sleep")
            self.assertEqual(sc2, 409)
            self.assertIn("正在生成", sd2["error"])

            # Clear local job -> manual sleep succeeds
            review_store.update_job(j["job_id"], {"status": "done"})
            sc3, sd3 = req("POST", "/api/cloud/sleep")
            self.assertEqual(sc3, 200)
            self.assertEqual(sd3["cloud"]["phase"], "idle")
            self.assertEqual(fake_client.power_off_count, 1)


