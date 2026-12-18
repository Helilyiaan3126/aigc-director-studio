"""Exercise edition gates, managed GPUs and all four HTTP execution lanes."""
import http.client
import json
import os
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch
from http.server import ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

import autodl_power as power
import cloud_preflight
import compiler
import compute_targets
import engine_settings
import executors
import review_store
import server
import workflow_manager as workflows
import test_remote_http as fixtures


class FakeCloud:
    def __init__(self, urls):
        self.urls = urls
        self.running = set()
        self.wakes = []
        self.stops = []

    def get_status(self, uid):
        return "running" if uid in self.running else "shutdown"

    def get_snapshot(self, uid):
        return {"service_6006_domain": self.urls[uid]}

    def power_on(self, uid):
        self.wakes.append(uid)
        self.running.add(uid)
        return {"code": "Success"}

    def power_off(self, uid):
        self.stops.append(uid)
        self.running.remove(uid)
        return {"code": "Success"}


class ExtendedComfy(fixtures.ComfyMock):
    def do_GET(self):
        if self.path in ("/queue", "/system_stats", "/object_info"):
            self.record()
            self.respond({"Example": {"input": {}}} if self.path == "/object_info" else {})
        else:
            super().do_GET()

    def do_POST(self):
        if self.path == "/free":
            self.record()
            self.server.free_body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            self.respond({})
        else:
            super().do_POST()


class ProTests(unittest.TestCase):
    def setUp(self):
        fixtures.RemoteTests.setUp(self)
        self.profiles = self.root / "profiles"
        self.profiles.mkdir()
        self.graph = {"1": {"class_type": "Example", "inputs": {"vae_name": "test.safetensors"}}}

    def patch(self, obj, key, value):
        ctx = patch.object(obj, key, value)
        ctx.start()
        self.addCleanup(ctx.stop)

    def serve(self, handler):
        srv = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=lambda: srv.serve_forever(poll_interval=.01), daemon=True)
        thread.start()
        self.addCleanup(lambda: (srv.shutdown(), srv.server_close()))
        return srv

    def comfy(self):
        srv = self.serve(ExtendedComfy)
        srv.free_body = None
        srv.calls, srv.uploads, srv.graphs = [], [], {}
        srv.video, srv.history_status, srv.on_history = False, [], None
        srv.fail_upload, srv.drop_response = None, False
        return srv, f"http://127.0.0.1:{srv.server_port}"

    def test_settings_visibility_and_target_fallback(self):
        self.patch(engine_settings, "ROOT", self.root)
        (self.root / "engine_config.json").write_text('{"STUDIO_EDITION":"pro"}')
        with patch.dict(os.environ, {"LOCAL_COMFY_VIDEO_URL": "", "LOCAL_COMFY_IMAGE_URL": "off"}, clear=True):
            cfg = engine_settings.load_engine_config()
            self.assertEqual(cfg["LOCAL_COMFY_VIDEO_URL"], "http://127.0.0.1:8188")
            self.assertEqual(cfg["LOCAL_COMFY_IMAGE_URL"], "")
            self.assertTrue(cfg["LOCAL_GPU_SHARED"])
            os.environ["STUDIO_EDITION"] = "invalid"
            friend_cfg = engine_settings.load_engine_config()
            self.assertEqual(friend_cfg["STUDIO_EDITION"], "friend")
            self.assertTrue(friend_cfg["FEATURE_LOCAL_GPU"])
            self.assertEqual(compute_targets.resolve_shot_target({"compute_target": "local:video"}, {}, friend_cfg), "local:video")
        with self.assertRaises(ValueError):
            compute_targets.resolve_shot_target({"compute_target": "local:image"}, {}, cfg)
        with patch.object(compute_targets, "_comfy_get_json", return_value=(503, None)):
            with self.assertRaisesRegex(ValueError, "未配置云端 Token"):
                compute_targets.resolve_shot_target({}, {}, cfg)
        with patch.object(compute_targets, "_comfy_get_json", return_value=(200, {})):
            self.assertEqual(compute_targets.resolve_shot_target({}, {}, cfg), "local:video")
        for pid, friend, pro in [("local_demo", False, True), ("legacy", True, False), ("archive", False, False)]:
            workflows.create_workflow(dict(id=pid, enabled=friend, pro_enabled=pro, graph=self.graph), self.profiles)
        with patch.dict(os.environ, {"H3_SHOW_ALL_PROFILES": "0"}):
            pro = compiler.load_profiles(self.profiles, edition="pro")
            self.assertEqual(list(pro), ["local_demo"])
            self.assertEqual(compiler.build_profile_schema(pro["local_demo"])["backend"], "local")
            self.assertEqual(list(compiler.load_profiles(self.profiles, edition="friend")), ["legacy"])
            self.assertEqual(list(compiler.load_profiles(self.profiles, edition="pro", include_disabled=False)), ["local_demo"])
            self.assertEqual(len(compiler.load_profiles(self.profiles, include_disabled=True)), 3)

    def test_four_lane_overlap_and_local_profile_switch(self):
        lanes = ["local:video", "local:image", "cloud:primary", "cloud:backup"]
        servers, urls = {}, {}
        barrier = threading.Barrier(4, timeout=5)
        for lane in lanes:
            servers[lane], urls[lane] = self.comfy()
            servers[lane].on_history = lambda _: barrier.wait()
        fake = FakeCloud({key: urls["cloud:" + key] for key in ("primary", "backup")})
        mgr = power.AutodlPowerManager(client_factory=lambda *_: fake, probe_ready_fn=lambda *_: True)
        self.patch(executors, "AUTODL_MANAGER", mgr)
        self.cfg.update(STUDIO_EDITION="pro", AUTODL_CONCURRENCY_MODE="parallel", AUTODL_TOKEN="test",
                        REMOTE_COMFY_TOKEN="mock", AUTODL_PRIMARY_INSTANCE_UUID="primary",
                        AUTODL_BACKUP_INSTANCE_UUID="backup", LOCAL_COMFY_VIDEO_URL=urls["local:video"],
                        LOCAL_COMFY_IMAGE_URL=urls["local:image"], LOCAL_GPU_SHARED=False)
        self.patch(executors, "load_engine_config", lambda: self.cfg)
        self.patch(executors, "_LAST_PROFILE", {})
        shot = fixtures.RemoteTests.shot(self)

        def job(target, index, profile):
            row = dict(shot, compute_target=target, shot_id=f"shot{index}", profile=profile)
            batch = review_store.create_batch(dict(project_id="test", title="test", shots=[row], shot_count=1))
            return review_store.create_job(batch)["job_id"]

        self.patch(executors, "_started", False)
        self.patch(executors, "_idle_watchdog", lambda: None)
        executors.ensure_worker()
        ids = [job(lane, i, "first") for i, lane in enumerate([*lanes[:2], "cloud:auto", "cloud:auto"])]
        for job_id in ids:
            executors.enqueue_job(job_id)
        deadline = time.monotonic() + 8
        while any(review_store.get_job(j)["status"] in ("queued", "running") for j in ids):
            if time.monotonic() > deadline:
                self.fail("GPU lanes did not finish concurrently")
            time.sleep(.01)
        results = [review_store.get_job(j) for j in ids]
        self.assertEqual([r["status"] for r in results], ["done"] * 4)
        self.assertEqual({r["lane"] for r in results}, set(lanes))
        self.assertCountEqual(fake.wakes, ["primary", "backup"])
        servers["local:image"].on_history = None
        switch = job("local:image", 5, "second")
        executors.run_job(switch)
        self.assertEqual(review_store.get_job(switch)["status"], "done")
        self.assertEqual(servers["local:image"].free_body, {"unload_models": True, "free_memory": True})
        for lane, srv in servers.items():
            headers = [h.get("Authorization") for _, _, h in srv.calls]
            self.assertTrue(all(h == (None if lane.startswith("local:") else "Bearer mock") for h in headers))

    def test_power_independence_extra_preference_and_idle(self):
        cfg = dict(AUTODL_PRIMARY_INSTANCE_UUID="primary-test", AUTODL_BACKUP_INSTANCE_UUID="backup-test",
                   AUTODL_TOKEN="test", AUTODL_PREFERRED_SLOT="backup", AUTODL_IDLE_SHUTDOWN_MINUTES=1,
                   AUTODL_EXTRA_INSTANCES_JSON='[{"slot":"gpu3","label":"third","uuid":"extra-test"}]')
        fake = FakeCloud({})
        for name, uid in power.AutodlPowerManager.configured_slots(cfg):
            fake.urls[uid] = "http://gpu.test/" + name
        now, busy = [10], set()
        barrier = threading.Barrier(2, timeout=3)
        def probe(url, _):
            if not barrier.broken and now[0] == 10:
                barrier.wait()
            return True
        mgr = power.AutodlPowerManager(client_factory=lambda *_: fake, probe_ready_fn=probe,
                                      probe_queue_busy_fn=lambda url, _: url in busy, monotonic_fn=lambda: now[0])
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(mgr.ensure_ready, cfg, slot=s) for s in ("primary", "backup")]
            self.assertEqual([f.result()[0] for f in futures], ["primary", "backup"])
        now[0] += 1
        busy.add(fake.urls["backup-test"])
        self.assertEqual(mgr.ensure_ready(cfg, allow_parallel_spillover=True)[0], "primary")
        mgr.ensure_ready(cfg, slot="gpu3")
        mgr.on_job_finished(False, slot="gpu3")
        now[0] += 120
        self.assertTrue(mgr.check_idle_shutdown(cfg, has_active_jobs_fn=lambda: True, active_slots_fn=lambda: {"backup"}))
        self.assertEqual(fake.stops, ["primary-test"])
        busy.clear()
        cfg.update(AUTODL_ERROR_HOLD_MAX_MINUTES=3, AUTODL_IDLE_SHUTDOWN_MINUTES=0)
        now[0] += 60
        self.assertFalse(mgr.check_idle_shutdown(cfg, has_active_jobs_fn=lambda: True))
        self.assertTrue(mgr.check_idle_shutdown(cfg, has_active_jobs_fn=lambda: False))
        self.assertEqual(fake.running, {"backup-test"})
        status = mgr.get_public_status(cfg)
        self.assertEqual(len(status["slots"]), 3)
        self.assertNotIn("extra-test", json.dumps(status))

    def test_workflow_http_crud_preflight_and_gates(self):
        self.patch(compiler, "PROFILES_DIR", self.profiles)
        comfy, url = self.comfy()
        cfg = dict(STUDIO_EDITION="friend", LOCAL_COMFY_IMAGE_URL=url, REMOTE_COMFY_TOKEN="test")
        self.patch(server, "load_engine_config", lambda: cfg)
        srv = self.serve(server.H3Handler)

        def api(method, path="", data=None, status=200):
            conn = http.client.HTTPConnection("127.0.0.1", srv.server_port, timeout=3)
            try:
                conn.request(method, "/api/" + path, json.dumps(data) if data is not None else None)
                response = conn.getresponse()
                result = json.loads(response.read())
                self.assertEqual(response.status, status, result)
                return result
            finally:
                conn.close()

        for method, suffix in (("POST", ""), ("PUT", "/original"), ("DELETE", "/original")):
            api(method, "workflows" + suffix, {}, status=403)
        cfg["STUDIO_EDITION"] = "pro"
        root = "workflows"
        item = root + "/original"
        payload = dict(id="original", graph=self.graph, enabled=True)
        created = api("POST", root, payload, 201)
        self.assertEqual(created["workflow"]["model_refs"], ["test.safetensors"])
        api("POST", root, payload, 409)
        api("POST", root, dict(id="../unsafe", graph=self.graph), 422)
        api("POST", root, dict(id="invalid", graph={"1": None}), 422)
        api("POST", root, dict(id="copy", clone_from="original"), 201)
        self.assertFalse(api("GET", root + "/copy")["workflow"]["enabled"])
        # Non-loopback Origin is rejected on Pro writes
        conn = http.client.HTTPConnection("127.0.0.1", srv.server_port, timeout=3)
        try:
            conn.request("PUT", "/api/" + item, json.dumps({"label": "Hijack"}), {"Origin": "https://evil.example"})
            self.assertEqual(conn.getresponse().status, 403)
        finally:
            conn.close()
        api("PUT", item, dict(label="Updated", notes="Note", graph={"2": {"class_type": "Example", "inputs": {}}}))
        self.assertEqual(api("GET", item)["workflow"]["label"], "Updated")
        self.assertEqual(api("GET", root + "/copy")["graph"], self.graph)
        api("DELETE", item, status=409)
        self.assertEqual(len(api("GET", "profiles?scope=all")["profiles"]), 2)
        self.assertEqual(len(api("GET", root)["workflows"]), 2)
        opts = dict(target="local:image")
        self.assertTrue(api("POST", item + "/preflight", opts)["ok"])
        draft_check = api("POST", item + "/preflight", dict(opts, graph={"9": {"class_type": "MissingNodeX", "inputs": {}}}))
        self.assertFalse(draft_check["ok"])
        self.assertEqual(draft_check["missing_nodes"][0]["class_type"], "MissingNodeX")
        self.assertEqual(len(api("POST", root + "/preflight-all", dict(opts, include_disabled=True))["results"]), 2)
        targets = api("GET", "targets?probe=1")["targets"]
        self.assertTrue(next(t for t in targets if t["id"] == "local:image")["comfyReady"])
        self.assertTrue(all("Authorization" not in h for _, _, h in comfy.calls))
        api("PUT", item, dict(enabled=False))
        api("DELETE", item)
        api("GET", item, status=404)
        self.assertFalse((self.profiles / "original.api.json").exists())

    def test_shared_local_gpu_serializes_8188_and_8189_with_free(self):
        vid_srv, vid_url = self.comfy()
        img_srv, img_url = self.comfy()
        active_local, max_local = [0], [0]
        lock = threading.Lock()
        def track(_):
            with lock:
                active_local[0] += 1
                max_local[0] = max(max_local[0], active_local[0])
            time.sleep(0.15)
            with lock:
                active_local[0] -= 1
        vid_srv.on_history = track
        img_srv.on_history = track
        self.cfg.update(STUDIO_EDITION="pro", LOCAL_COMFY_VIDEO_URL=vid_url, LOCAL_COMFY_IMAGE_URL=img_url, LOCAL_GPU_SHARED=True)
        self.patch(executors, "load_engine_config", lambda: self.cfg)
        self.patch(executors, "_LAST_PROFILE", {})
        self.patch(executors, "_LAST_LOCAL_LANE", None)
        self.patch(executors, "_started", False)
        self.patch(executors, "_idle_watchdog", lambda: None)
        executors.ensure_worker()
        shot = fixtures.RemoteTests.shot(self)
        ids = []
        for idx, target in enumerate(("local:video", "local:image")):
            row = dict(shot, compute_target=target, shot_id=f"shared{idx}", profile="p1")
            batch = review_store.create_batch(dict(project_id="test", title="test", shots=[row], shot_count=1))
            ids.append(review_store.create_job(batch)["job_id"])
        for jid in ids:
            executors.enqueue_job(jid)
        deadline = time.monotonic() + 8
        while any(review_store.get_job(j)["status"] in ("queued", "running") for j in ids):
            if time.monotonic() > deadline:
                self.fail("Shared local jobs timed out")
            time.sleep(0.01)
        self.assertEqual([review_store.get_job(j)["status"] for j in ids], ["done", "done"])
        self.assertEqual(max_local[0], 1)
        self.assertTrue(vid_srv.free_body is not None or img_srv.free_body is not None)

    def test_delete_retains_shared_template(self):
        workflows.create_workflow(dict(id="first", graph=self.graph), self.profiles)
        manifest = self.profiles / "second.profile.json"
        manifest.write_text(json.dumps(dict(id="second", label="Second", enabled=False, template="first.api.json")))
        workflows.delete_workflow("first", self.profiles)
        self.assertEqual(workflows.get_workflow("second", self.profiles)["graph"], self.graph)
        workflows.delete_workflow("second", self.profiles)
        self.assertEqual(list(self.profiles.iterdir()), [])

    def test_workflow_failed_manifest_replace_rolls_back_graph(self):
        original = workflows.create_workflow({"id": "demo", "graph": self.graph}, self.profiles)
        replace = os.replace

        def fail_manifest(src, dst):
            if dst.name.endswith(".profile.json"):
                raise OSError("simulated write failure")
            replace(src, dst)

        with patch.object(workflows.os, "replace", side_effect=fail_manifest), self.assertRaises(OSError):
            workflows.update_workflow("demo", {
                "label": "new", "graph": {"1": {"class_type": "New", "inputs": {}}}
            }, self.profiles)
        self.assertEqual(workflows.get_workflow("demo", self.profiles), original)
        self.assertEqual(len(list(self.profiles.iterdir())), 2)

    def test_compile_target_alias_invalid_target_and_archived_profiles(self):
        spec = dict(project_id="test", shot_id="test", profile="h3_image_t2i", output_dir=str(self.root),
                    prompt_zh="图像", target="cloud:gpu3")
        self.assertEqual(compiler.compile_shot(spec)["compute_target"], "cloud:gpu3")
        with self.assertRaises(compiler.CompileError):
            compiler.compile_shot(dict(spec, compute_target="cloud:../escape"))
        with self.assertRaises(ValueError):
            compute_targets.resolve_shot_target({"compute_target": "cloud:gpu3"}, {}, {})
        workflows.create_workflow(dict(id="archive", enabled=False, pro_enabled=False, graph=self.graph), self.profiles)
        with patch.dict(os.environ, {"H3_SHOW_ALL_PROFILES": "1"}):
            self.assertIn("archive", compiler.load_profiles(self.profiles, edition="friend"))
            self.assertNotIn("archive", compiler.load_profiles(self.profiles, include_disabled=False))

    def test_preflight_specific_stopped_slot_never_wakes_or_probes_sibling(self):
        cfg = dict(AUTODL_PRIMARY_INSTANCE_UUID="primary-uuid", AUTODL_BACKUP_INSTANCE_UUID="backup-uuid",
                   AUTODL_TOKEN="mock")
        fake = FakeCloud({"primary-uuid": "http://unused"})
        fake.running.add("primary-uuid")
        with patch.object(cloud_preflight, "AutodlProClient", return_value=fake), patch.object(
            cloud_preflight, "_comfy_get_json", side_effect=AssertionError("unexpected endpoint probe")
        ):
            url, _ = cloud_preflight.resolve_target_comfy_url(cfg, "cloud:backup")
        self.assertIsNone(url)
        self.assertEqual(fake.wakes, [])

    def test_same_lane_exclusive_and_safe_fallback_to_busy_gpu(self):
        cfg = dict(AUTODL_TOKEN="mock", AUTODL_PRIMARY_INSTANCE_UUID="primary-uuid",
                   AUTODL_BACKUP_INSTANCE_UUID="backup-uuid", AUTODL_CONCURRENCY_MODE="parallel")
        fake = FakeCloud({"primary-uuid": "http://busy"})
        fake.running.add("primary-uuid")
        mgr = power.AutodlPowerManager(client_factory=lambda *_: fake, probe_ready_fn=lambda *_: True,
                                      probe_queue_busy_fn=lambda *_: True)
        with patch.object(fake, "power_on", return_value={"code": "InternalError"}) as wake:
            self.assertEqual(mgr.ensure_ready(cfg)[0], "primary")
            wake.assert_called_once_with("backup-uuid")

        entered = threading.Event()
        acquired = threading.Event()
        def contender():
            entered.set()
            with executors._reserve("local:image", {}, set()):
                acquired.set()

        with ThreadPoolExecutor(max_workers=1) as worker:
            with executors._reserve("local:image", {}, set()):
                future = worker.submit(contender)
                self.assertTrue(entered.wait(1))
                self.assertFalse(acquired.wait(.05))
            future.result(timeout=1)
            self.assertTrue(acquired.is_set())

    def test_profile_chain_respects_manual_quality_and_aggregates_failures(self):
        cfg = dict(AUTODL_TOKEN="test", AUTODL_PRIMARY_INSTANCE_UUID="p",
                   AUTODL_EXTRA_INSTANCES_JSON=[dict(slot="quality", uuid="q", manualOnly=True)],
                   FEATURE_LOCAL_GPU=True)
        cloud = FakeCloud({"p": "http://primary.invalid", "q": "http://quality.invalid"})
        mgr = power.AutodlPowerManager(client_factory=lambda *_: cloud, probe_ready_fn=lambda *_: True)
        self.patch(executors, "AUTODL_MANAGER", mgr)
        self.enterContext(patch.object(executors, "update_job"))
        self.enterContext(patch.object(executors, "submit", side_effect=lambda *args, target_slot, **kw: {"slot": target_slot}))
        self.enterContext(patch.object(executors, "collect", side_effect=lambda shot, cfg, binding, **kw: binding))
        def run(tier, config=cfg):
            return executors._execute("job", dict(profile=f"cloud_u32_{tier}p", compute_target="auto"), config, None)
        for tier in (480, 768):
            self.assertEqual(run(tier)["slot"], "primary")
        self.assertEqual(cloud.wakes, ["p"])
        self.assertEqual(run(1080)["slot"], "primary")
        self.assertEqual(cloud.wakes, ["p"])
        self.assertEqual(run(1080, dict(cfg, AUTODL_EXTRA_INSTANCES_JSON=[]))["slot"], "primary")
        cloud.running.clear()
        wake = cloud.power_on
        with patch.object(cloud, "power_on", side_effect=lambda uid: {"code": "InternalError"} if uid == "q" else wake(uid)) as attempts:
            self.assertEqual(run(1080)["slot"], "primary")
            self.assertEqual([c.args[0] for c in attempts.call_args_list], ["p"])
        self.assertFalse(mgr._pool(cfg)["quality"].error_hold)
        cloud.running.clear()
        with patch.object(cloud, "power_on", return_value={"code": "InternalError"}):
            with self.assertRaisesRegex(executors.BeforeSubmission, "cloud:primary.*库存不足.*可手动切至本机显卡执行"):
                run(1080)

    def test_manual_only_extra_slot_never_auto_wakes_but_supports_explicit_and_idle(self):
        cfg = dict(
            AUTODL_TOKEN="mock",
            AUTODL_PRIMARY_INSTANCE_UUID="primary-uuid",
            AUTODL_EXTRA_INSTANCES_JSON=json.dumps([
                {"slot": "quality", "uuid": "quality-uuid", "label": "96G画质机", "manualOnly": True}
            ]),
            AUTODL_CONCURRENCY_MODE="failover",
            AUTODL_IDLE_SHUTDOWN_MINUTES=15,
        )
        fake = FakeCloud({"primary-uuid": "http://p", "quality-uuid": "http://q"})
        clock = [0.0]
        mgr = power.AutodlPowerManager(
            client_factory=lambda *_: fake,
            probe_ready_fn=lambda *_: True,
            probe_queue_busy_fn=lambda *_: False,
            sleep_fn=lambda *_: None,
            monotonic_fn=lambda: clock[0],
        )
        # 1. cloud:auto skips manualOnly even if primary has NoCapacity
        self.assertEqual(compute_targets.cloud_slots(cfg, include_manual=False), ["primary"])
        self.assertEqual(compute_targets.cloud_slots(cfg, include_manual=True), ["primary", "quality"])
        self.assertEqual(compute_targets.resolve_shot_target({"compute_target": "cloud:quality"}, {}, cfg), "cloud:quality")
        self.assertEqual(mgr.candidates(cfg), ["primary"])
        with patch.object(fake, "power_on", side_effect=lambda uid: {"code": "InternalError"} if uid == "primary-uuid" else {"code": "Success"}):
            with self.assertRaises(power.NoCapacity):
                mgr.ensure_ready(cfg)
        self.assertEqual(fake.wakes, [])
        with self.assertRaisesRegex(ValueError, "手动"):
            mgr.start_wake_async(dict(cfg, AUTODL_PRIMARY_INSTANCE_UUID=""))
        # 2. Explicit cloud:quality wakes quality slot cleanly
        slot, url = mgr.ensure_ready(cfg, slot="quality")
        self.assertEqual((slot, url), ("quality", "http://q"))
        self.assertEqual(fake.wakes, ["quality-uuid"])
        pub = mgr.get_public_status(cfg, cached_only=True)
        qrow = next(r for r in pub["slots"] if r["slot"] == "quality")
        self.assertTrue(qrow["manualOnly"])
        # 3. Idle shutdown still powers off the manualOnly slot after 15 minutes
        clock[0] = 16 * 60.0
        self.assertTrue(mgr.check_idle_shutdown(cfg, has_active_jobs_fn=lambda: False))
        self.assertEqual(fake.stops, ["quality-uuid"])

