"""Offline integration tests for the standalone AutoDL gateway."""
import concurrent.futures
import contextlib
import http.client
import importlib.util
import json
import os
import socket
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

source = Path(__file__).resolve().parents[2] / "scripts/autodl/cloud_gateway_6006.py"
spec = importlib.util.spec_from_file_location("cloud_gateway", source)
gw = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gw)


class MockBackend(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, value):
        data = value if isinstance(value, bytes) else json.dumps(value).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_DELETE(self):
        self.send({})

    def do_GET(self):
        if self.path == "/v1/videos/vid_test/events":
            return self.send(b'event: progress\ndata: {"progress":47,"stage":"sampling"}\n\nevent: completed\ndata: {"wall_ms":42}\n\n')
        if self.path == "/v1/videos/vid_test/content":
            return self.send(b"rendered")
        if self.path == "/ws":
            self.wfile.write(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nfirst")
            self.wfile.write(self.rfile.read(4))
        elif self.path == "/view":
            self.wfile.write(b"HTTP/1.1 206 Partial Content\r\nTransfer-Encoding: chunked\r\nConnection: X-Omit\r\nX-Omit: yes\r\n\r\n3\r\nabc\r\n2\r\nde\r\n0\r\n\r\n")
        elif self.path == "/queue":
            self.send(dict(queue_running=self.server.queue, queue_pending=[]))
        else:
            self.send(dict(ready=True))

    def do_POST(self):
        if self.headers.get("Transfer-Encoding") == "chunked":
            data = bytearray()
            while length := int(self.rfile.readline(), 16):
                data.extend(self.rfile.read(length))
                assert self.rfile.read(2) == b"\r\n"
            assert self.rfile.readline() == b"\r\n"
        else:
            data = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if self.path == "/upload/image":
            self.send(dict(bytes=len(data), last=data[-1]))
            return
        args = json.loads(data)
        self.server.events.append((self.server.name+self.path, args))
        if self.path == "/v1/videos":
            self.server.entered.set()
            self.server.release.wait(5)
            self.send(dict(id="vid_test",status="queued"))
        else:
            self.send({})


class QuietHandler(gw.Handler):
    def log_message(self, *args):
        pass


class GatewayTests(unittest.TestCase):
    def serve(self, handler):
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=server.serve_forever, kwargs={"poll_interval":.02}, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.events = []
        self.comfy = self.serve(MockBackend)
        self.tela = self.serve(MockBackend)
        self.tela.release = threading.Event()
        self.tela.release.set()
        self.tela.entered = threading.Event()
        self.comfy.queue = []
        for server, name in ((self.comfy, "comfy"), (self.tela, "tela")):
            server.name = name
            server.events = self.events
        url = lambda s: "http://127.0.0.1:"+str(s.server_port)
        cfg = gw.arguments(["--comfy-url", url(self.comfy), "--tela-url", url(self.tela),
                            "--tela-bin", sys.executable, "--tela-models", str(self.root/"models"),
                            "--work-dir", temp.name, "--auth-token", "", "--max-upload-mb","1"])
        self.g = gw.Gateway(cfg)
        self.addCleanup(self.g.close)
        self.server = self.serve(QuietHandler)
        self.server.gateway = self.g

    def call(self, path, body=None, headers=None):
        if isinstance(body, dict):
            body = json.dumps(body)
        with contextlib.closing(http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=8)) as conn:
            conn.request("POST" if body is not None else "GET", path, body, headers or {})
            with conn.getresponse() as resp:
                data = resp.read()
                if resp.getheader("Content-Type") == "application/json" or path == "/upload/image":
                    data = json.loads(data)
                return resp.status, data, dict(resp.getheaders())

    def test_proxy(self):
        code, data, headers = self.call("/view")
        self.assertEqual((206, b"abcde"), (code,data))
        self.assertNotIn("Transfer-Encoding", headers)
        self.assertNotIn("X-Omit", headers)
        body = b"x"*gw.CHUNK+b"z"
        self.assertEqual(self.call("/upload/image",body)[1], dict(bytes=len(body),last=122))

    def test_chunked_request(self):
        body = iter([b"x"*gw.CHUNK, b"end"])
        code, data, _ = self.call("/upload/image", body)
        self.assertEqual((code,data), (200,dict(bytes=gw.CHUNK+3,last=100)))

    def test_queue_fallback(self):
        self.comfy.shutdown()
        self.comfy.server_close()
        self.assertEqual(self.call("/queue")[1],dict(queue_pending=[],queue_running=[],tela_active=False))
        self.wait_done(self.job())

    def test_render_error(self):
        self.comfy.queue = [[0,"existing"]]
        self.g.cfg.drain_timeout = 0
        path = self.job()
        for _ in range(100):
            job = self.call(path)[1]
            if job["status"] == "error":
                break
            time.sleep(.01)
        self.assertEqual(job["status"], "error")
        self.assertIn("drain",job["error"])
        self.assertEqual(self.call(path+"/output")[0],409)
        self.assertFalse(self.tela.entered.is_set())

    def test_websocket(self):
        with socket.create_connection(self.server.server_address, timeout=3) as sock, sock.makefile("rb") as reader:
            sock.sendall(b"GET /ws HTTP/1.1\r\nHost: test\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nping")
            self.assertIn(b"101", reader.readline())
            while reader.readline() not in (b"\r\n",b""):
                pass
            self.assertEqual(reader.read(9), b"firstping")

    def test_health(self):
        model = self.g.models/"loras"/"nested"/"one"
        model.parent.mkdir(parents=True)
        model.write_bytes(b"x")
        (model.parent/"zero").touch()
        code, health, _ = self.call("/tela/health")
        self.assertEqual(code, 200)
        self.assertTrue(health["tela_bin_ready"] and health["tela_ready"])
        self.assertEqual(health["models"]["loras"], ["nested/one"])
        self.assertNotIn(str(self.root), str(health))

    def upload(self, name="x.png"):
        return self.call("/tela/upload", b"raw", {"X-Filename":name})

    def test_upload(self):
        aid = self.upload()[1]["asset_id"]
        self.assertEqual((self.g.uploads/aid).read_bytes(), b"raw")
        for bad in ("../x.png", "a\\b.png", "bad.exe"):
            self.assertEqual(self.upload(bad)[0], 400)
        for field in ("file","image"):
            body = (f'--bound\r\nContent-Disposition: form-data; name="{field}"; filename="b.jpg"\r\n\r\n').encode()+b"\x00abc\r\n--bound--\r\n"
            code, data, _ = self.call("/tela/upload", body, {"Content-Type":"multipart/form-data; boundary=bound"})
            self.assertEqual(code, 200)
            self.assertEqual((self.g.uploads/data["asset_id"]).read_bytes(), b"\x00abc")
        self.assertEqual(self.call("/tela/upload",b"z"*(gw.CHUNK+1),{"X-Filename":"x.png"})[0],413)

    def job(self, **kwargs):
        code, j, _ = self.call("/tela/jobs", dict(prompt="scene", **kwargs))
        self.assertEqual(code,202,j)
        return "/tela/jobs/"+j["job_id"]

    def wait_done(self, path):
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            data = self.call(path)[1]
            if data["status"] in ("done","error"):
                self.assertEqual(data["status"], "done", data)
                return data
            time.sleep(.01)
        self.fail("render timeout")

    def test_job(self):
        aid = self.upload()[1]["asset_id"]
        for key in ("refs","first_frame","last_frame","audio"):
            for bad in ("../outside.png","f"*32+"/absent.png"):
                value = [bad+":512"] if key == "refs" else bad
                self.assertEqual(self.call("/tela/jobs", {"prompt":"s",key:value})[0],400)
        self.assertEqual(self.call("/tela/jobs", {"prompt":" "})[0],400)
        path = self.job(refs=[aid+":512"],first_frame=aid,last_frame=aid,audio=aid,media_type="video")
        data = self.wait_done(path)
        self.assertEqual(data["metrics"]["wall_ms"],42)
        self.assertEqual(data["progress"], 47)
        code, result, headers = self.call(path+"/output")
        self.assertEqual((code,result,headers["Content-Type"],headers["Content-Length"]), (200,b"rendered","video/mp4","8"))
        render = self.events[-1][1]
        self.assertEqual(render["refs"], [str(self.g.uploads/aid)+":512"])
        self.assertEqual(self.call("/tela/jobs/missing/output")[0],404)

    def test_gateway_guards_legacy_pinned_payloads(self):
        image = self.upload("hero.png")[1]["asset_id"]
        video = self.upload("room_360_ref_22f.mp4")[1]["asset_id"]
        request = dict(first_frame=image, refs=[image, video], cfg=3.5, sampler="lcm", steps=6,
                       options=["quant=vae-video-enc=int8", "quant=vae-video-dec=int8",
                                "lora=pika.safetensors", "shift=12/3", "knots=1,0", "pins=f0"])
        path = self.job(**request)
        result = self.wait_done(path)
        self.assertIn("vae-video-enc=fp16", result["resolved_quant"])
        self.assertIn("vae-video-dec=fp16", result["resolved_quant"])
        sent = self.g.jobs[path.split("/")[-1]]["payload"]
        self.assertEqual([sent[k] for k in ("steps", "cfg", "sampler", "ref_cache")],
                         [20, 1.0, "res_multistep", "dna"])
        for opt in ("lora=none", "shift=9/3", "pins=0"):
            self.assertIn(opt, sent["options"])
        self.assertFalse(any("pika" in opt or opt.startswith("knots=") for opt in sent["options"]))
        for bad in ("pins=0,none", "pins=f-1", "pins=3.5", "lora=H3_speed_slider_1.1", "shift=9/7"):
            self.assertEqual(self.call("/tela/jobs", dict(prompt="scene", refs=[image, video], options=[bad]))[0], 400)

    def test_gateway_locks_accelerated_shift_and_keeps_image_quant(self):
        path = self.job(options=["lora=pika.safetensors", "shift=9/7"])
        self.wait_done(path)
        sent = self.g.jobs[path.split("/")[-1]]["payload"]
        self.assertIn("shift=12/3", sent["options"])
        self.assertNotIn("shift=9/7", sent["options"])
        self.assertEqual(self.g.resolve_options(["quant=dit=w4a8"], video=False)[0], ["quant=dit=w4a8"])
        ref = self.upload("test.png")[1]["asset_id"]
        self.assertEqual(self.call("/tela/jobs", dict(prompt="scene", refs=[ref + ":original"]))[0], 400)

    def test_cli_assets_and_decoder(self):
        aid = self.upload("source.mp4")[1]["asset_id"]
        for field in ("extend", "dub", "input_media"):
            args = {field: aid}
            if field == "input_media":
                args["upscaler"] = "relayvsr"
            def fake(command, **kwargs):
                self.assertEqual(kwargs["env"]["TELA_OFFLINE"], "1")
                flag = "-i" if field == "input_media" else "--" + field
                expected = str(self.g.uploads / aid) + (":39" if field == "extend" else "")
                self.assertEqual(command[command.index(flag)+1], expected)
                Path(command[command.index("-o")+1]).write_bytes(b"clip")
            with patch.object(gw.subprocess, "run", side_effect=fake):
                self.wait_done(self.job(**args))
            args[field] = "../outside.mp4"
            self.assertEqual(self.call("/tela/jobs", dict(prompt="scene", **args))[0], 400)
        weight = self.g.models / "vae/minimax_h3_video_vae_fp16.safetensors"
        weight.parent.mkdir(parents=True, exist_ok=True)
        weight.touch()
        with patch.dict(os.environ, TELA_VIDEO_VAE_DEC="auto"):
            opts, info = self.g.resolve_options(["quant=vae-video-dec=int8"])
            self.assertIn("quant=vae-video-dec=fp16", opts)
            self.assertIn("vae-video-enc=fp16", info["resolved_quant"])

    def test_handoff(self):
        self.comfy.queue = [[0,"existing"]]
        self.tela.release.clear()
        path = self.job()
        self.assertFalse(self.tela.entered.wait(.15))
        self.comfy.queue.clear()
        self.assertTrue(self.tela.entered.wait(3))
        with concurrent.futures.ThreadPoolExecutor() as pool:
            prompt = pool.submit(self.call,"/prompt",{"prompt":{}})
            self.assertEqual(self.call(path+"/output")[0],409)
            self.assertFalse(prompt.done())
            self.tela.release.set()
            self.assertEqual(prompt.result()[0],200)
        self.assertEqual(self.events, [("comfy/free",dict(unload_models=True, free_memory=True)),
                        ("tela/v1/videos", self.events[1][1]), ("tela/free",{}), ("comfy/prompt",{"prompt":{}})])
        self.assertEqual(self.g.active_backend,"comfy")
        self.assertTrue(self.call("/tela/free",{})[1]["freed"])

    def test_watchdog(self):
        self.tela.release.clear()
        first = self.job()
        self.assertTrue(self.tela.entered.wait(3))
        second = self.job()
        data = self.call("/queue")[1]
        self.assertTrue(data["tela_active"])
        for key, path in (("queue_running",first),("queue_pending",second)):
            self.assertEqual(data[key][0][1],"tela:"+path.split("/")[-1])
        self.tela.release.set()
        self.wait_done(second)
        self.assertFalse(self.call("/queue")[1]["tela_active"])

    def test_ttl(self):
        path = self.g.uploads/self.upload()[1]["asset_id"]
        jid = self.job().split("/")[-1]
        self.wait_done("/tela/jobs/"+jid)
        for directory in (path.parent,self.g.outputs/jid):
            os.utime(directory,(1,1))
        self.g.cleanup()
        self.assertFalse(path.exists())
        self.assertFalse((self.g.outputs/jid).exists())

    def test_auth(self):
        self.g.cfg.auth_token = "secret"
        for header, values in (("Authorization",["Bearer secret","secret"]), ("X-Token",["secret"])):
            self.g.cfg.auth_header = header
            self.assertEqual(self.call("/queue")[0],401)
            for value in values:
                self.assertEqual(self.call("/queue",headers={header:value})[0],200)

    def test_managed_restart_signature(self):
        self.g.cfg.tela_url = "http://127.0.0.1:8765"
        with patch.object(gw.subprocess,"Popen") as spawn, patch.object(gw,"optional") as health:
            spawn.return_value.poll.return_value = None
            health.side_effect = [None, {"ready":True}, {"ready":True}, None, {"ready":True}]
            opts = ["checkpoint=a","quant=dit=w4a8","lora=b"]
            self.g.ensure(opts)
            self.g.ensure(opts)
            self.assertEqual(spawn.call_count,1)
            self.assertIn("off",spawn.call_args.args[0])
            self.g.ensure(["checkpoint=c","preload-codecs=on"])
            self.assertEqual(spawn.call_count,2)
            spawn.return_value.terminate.assert_called_once()
            self.assertIn("on",spawn.call_args.args[0])

    def test_engine_end_to_end_against_real_gateway(self):
        src_dir = str(Path(__file__).resolve().parents[1] / "src")
        if src_dir not in sys.path:
            sys.path.insert(0, src_dir)
        import cloud_preflight
        import compiler
        import compute_targets
        import executors

        for rel in (
            "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors",
            "nested/minimax_h3_fl2va_pruned_int8_convrot.safetensors",
            "loras/pika_h3_flex_ref2va_v1_bf16.safetensors",
            "loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors",
            "text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
            "vae/minimax_h3_video_vae_fp16.safetensors",
            "vae/minimax_h3_audio_vae_fp32.safetensors",
        ):
            p = self.g.models / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(b"w")

        gateway_url = f"http://127.0.0.1:{self.server.server_port}"
        ref_img = self.root / "ref.png"
        ref_img.write_bytes(b"\x89PNG\r\n\x1a\nref")
        out_dir = self.root / "out"
        env = {
            "STUDIO_EDITION": "pro",
            "LOCAL_TELA_ENABLED": "false",
            "LOCAL_COMFY_VIDEO_URL": "off",
            "LOCAL_COMFY_IMAGE_URL": "off",
            "AUTODL_TOKEN": "",
            "REMOTE_COMFY_PRIMARY_URL": gateway_url,
            "REMOTE_COMFY_BACKUP_URL": "",
            "REMOTE_COMFY_TOKEN": "gw-tok",
            "REMOTE_COMFY_AUTH_HEADER": "Authorization",
        }
        self.g.cfg.auth_token = "gw-tok"
        self.g.cfg.auth_header = "Authorization"
        with patch.dict(os.environ, env):
            import engine_settings
            cfg = dict(engine_settings.load_engine_config(), poll_interval=0.02)
            # 1. Remote preflight against real gateway /tela/health
            report = cloud_preflight.run_preflight(
                ["tela_w4a8_pika_480p", "tela_fl2va_w4a8_480p"],
                target="cloud:primary",
                cfg=cfg,
            )
            self.assertTrue(report["ok"], report)
            self.assertEqual(len(report["results"]), 2)
            # 2. Target probe discovers cloud tela capability
            targets = compute_targets.list_compute_targets(cfg, probe=True)["targets"]
            primary = next(t for t in targets if t["id"] == "cloud:primary")
            self.assertTrue(primary["telaAvailable"])
            self.assertTrue(primary["telaReady"])
            hybrid = "minimax-h3-hybrid-fl2va-ref2va-b25-49-int4-local.safetensors"
            with self.assertRaisesRegex(RuntimeError, "merge_tela_hybrid"):
                self.g.resolve_options(["checkpoint=" + hybrid])
            (self.g.models / "diffusion_models" / hybrid).touch()
            with patch.object(executors, "update_job"):
                orbit = out_dir / "room_360_ref_22f.mp4"
                orbit.parent.mkdir(exist_ok=True)
                orbit.write_bytes(b"video")
                mixed = compiler.compile_shot(dict(
                    project_id="p1", shot_id="mixed", compute_target="cloud:primary",
                    prompt_zh="混合参考", output_dir=str(out_dir), pins="f24", keyframe_until=0.6,
                    guidance="apg", slg="10,11:scale=1.0", ref_vlm_drop="off", ref_cache="auto",
                    window_frames=97, window_overlap=0, window_rope="local", window_blend="average",
                    qkv_chunk="auto", ram_budget="32gb",
                    refs=dict(first_frame=str(ref_img), last_frame=str(ref_img), image1=str(ref_img), video1=str(orbit))))
                executors._execute("mixed", mixed, cfg, None)
                body = [ev[1] for ev in self.events if ev[0] == "tela/v1/videos"][-1]
                self.assertEqual(body["model"], hybrid)
                for asset in (body["first_frame"], body["last_frame"], body["refs"][0]):
                    self.assertEqual(Path(asset).read_bytes(), ref_img.read_bytes())
                self.assertEqual(len(body["refs"]), 2)
                self.assertEqual(Path(body["refs"][1]).read_bytes(), b"video")
                self.assertIn("pins=24", body["options"])
                self.assertEqual((body["steps"], body["cfg"], body["sampler"]), (20, 1.0, "res_multistep"))
                self.assertIn("keyframe-until=0.6", body["options"])
                self.assertEqual(body["ref_cache"], "dna")
                for opt in ("guidance=apg", "slg=10,11:scale=1.0", "ref-vlm-drop=off", "window-frames=97",
                            "window-overlap=0", "window-rope=local", "window-blend=average",
                            "qkv-chunk=auto", "ram-budget=32gb"):
                    self.assertIn(opt, body["options"])
            # 3. Compile + execute Ref2VA and FL2VA through real executors -> tela_runner -> cloud_gateway_6006
            with patch.object(executors, "update_job"):
                ref_shot = compiler.compile_shot({
                    "project_id": "p1",
                    "shot_id": "s_ref",
                    "profile": "tela_w4a8_pika_480p",
                    "compute_target": "cloud:auto",
                    "prompt_zh": "测试多图参考云端渲染",
                    "refs": [str(ref_img) + ":0.92mp"],
                    "output_dir": str(out_dir),
                })
                rec1 = executors._execute("j1", ref_shot, cfg, None)
                self.assertEqual(rec1["exec_mode"], "remote_gateway")
                self.assertEqual(rec1["endpoint_slot"], "primary")
                self.assertFalse(rec1["is_local"])
                self.assertEqual(Path(rec1["video_path"]).read_bytes(), b"rendered")
                self.assertEqual(rec1["tela_metrics"]["wall_ms"], 42)
                last_render = [ev[1] for ev in self.events if ev[0] == "tela/v1/videos"][-1]
                self.assertTrue(last_render["refs"][0].endswith(":0.92mp"))
                self.assertNotIn("first_frame", last_render)

                fl_shot = compiler.compile_shot({
                    "project_id": "p1",
                    "shot_id": "s_fl",
                    "profile": "tela_fl2va_w4a8_480p",
                    "compute_target": "cloud:primary",
                    "prompt_zh": "测试首尾帧云端渲染",
                    "refs": {"first_frame": str(ref_img), "last_frame": str(ref_img)},
                    "output_dir": str(out_dir),
                })
                rec2 = executors._execute("j2", fl_shot, cfg, None)
                self.assertEqual(Path(rec2["video_path"]).read_bytes(), b"rendered")
                last_fl = [ev[1] for ev in self.events if ev[0] == "tela/v1/videos"][-1]
                self.assertTrue(Path(last_fl["first_frame"]).is_file())
                self.assertTrue(Path(last_fl["last_frame"]).is_file())
                for shot, receipt, render in ((ref_shot, rec1, last_render), (fl_shot, rec2, last_fl)):
                    spec = shot["tela_spec"]
                    expected = gw.CHECKPOINT_FALLBACKS[spec["checkpoint"]]
                    quant = ["dit=int8" if q == "dit=w4a8" else q for q in spec["quant"]]
                    snapshot = self.g.snapshot(receipt["tela_job_id"])
                    disk = json.loads(Path(receipt["receipt_path"]).read_text("utf8"))
                    self.assertEqual((disk["actual_checkpoint"], disk["actual_quant"], disk["variant_adapted"]),
                                     (expected, quant, True))
                    self.assertEqual((snapshot["resolved_checkpoint"], snapshot["resolved_quant"], snapshot["variant_adapted"]),
                                     (expected, quant, True))
                    import tela_runner
                    options = tela_runner.build_render_payload(spec, is_remote=True)["options"]
                    self.assertEqual(render["model"], expected)
                    self.assertNotIn("vram_budget", render)
                    self.assertEqual(render["options"], [opt for opt in options
                                                        if not opt.startswith(("checkpoint=", "quant=", "lora=", "vram-budget="))])
                    replay = json.loads(Path(receipt["video_path"]).with_suffix(".json").read_text("utf8"))
                    self.assertIn("checkpoint=" + expected, replay["options"])
                    (self.g.models / "diffusion_models" / spec["checkpoint"]).write_bytes(b"int4")
                    resolved, info = self.g.resolve_options(options)
                    self.assertEqual(resolved, options)
                    self.assertFalse(info["variant_adapted"])
                    self.assertEqual(info["resolved_checkpoint"], spec["checkpoint"])
