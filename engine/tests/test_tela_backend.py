"""Offline Tela integration tests. All services bind to ephemeral loopback ports."""
import json
import os
import socket
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

import test_profile_schema as fixtures
import cloud_preflight
import compiler
import compute_targets
import engine_settings
import executors
import local_hardware
import review_store
import server
import tela_runner
import workflow_manager


class MockTela(BaseHTTPRequestHandler):
    def reply(self, data, status=200):
        raw = data if isinstance(data, bytes) else json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        self.server.calls.append((self.path, self.headers.get("Authorization"), None))
        if self.path == "/v1/videos/vid_test/events":
            return self.reply(getattr(self.server, "events", b'event: progress\ndata: {"stage":"sampling","progress":42}\n\nevent: completed\ndata: {"frames":73,"wall_ms":25,"cache_hit":false}\n\n'))
        if self.path == "/v1/videos/vid_test":
            return self.reply(dict(status="completed", frames=73))
        if self.path == "/v1/videos/vid_test/content":
            return self.reply(b"video")
        if self.path == "/tela/health":
            return self.reply(self.server.health, getattr(self.server, "health_status", 200))
        if self.path == "/tela/jobs/job/output":
            return self.reply(b"remote video")
        if self.path == "/tela/jobs/job":
            status = self.server.states.pop(0) if self.server.states else "done"
            if isinstance(status, dict):
                return self.reply(status)
            if status == "retry":
                return self.reply({}, 429)
            return self.reply(dict(status=status, metrics={"frames": 73}))
        self.reply(dict(ready=True, gpu="mock", vram_free_mb=100, vram_total_mb=200))

    def do_DELETE(self):
        self.server.calls.append(("DELETE " + self.path, None, None))
        self.reply({})

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if self.path == "/tela/upload":
            self.server.calls.append((self.path, self.headers.get("Authorization"), raw))
            count = sum(route == "/tela/upload" for route, _, _ in self.server.calls)
            return self.reply(dict(asset_id=f"assets/{count}"))
        data = json.loads(raw) if raw else None
        self.server.calls.append((self.path, self.headers.get("Authorization"), data))
        if self.path == "/tela/jobs":
            return self.reply(dict(job_id="job"), getattr(self.server, "submit_status", 202))
        if self.path == "/v1/videos":
            return self.reply(dict(id="vid_test", status="queued"), 202)
        self.reply(dict(ok=True, frames=73, wall_ms=25, cache_hit=False, vram_free_mb=100))

    def log_message(self, *args):
        pass


class TelaTests(unittest.TestCase):
    _http = fixtures.ProfileSchemaTests._http
    _start_test_server = fixtures.ProfileSchemaTests._start_test_server

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=fixtures.ENGINE_ROOT)
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.daemon = ThreadingHTTPServer(("127.0.0.1", 0), MockTela)
        self.daemon.calls = []
        self.daemon.states = []
        self.daemon.health = dict(ok=True, available=True, tela_bin_ready=True, busy=True)
        threading.Thread(target=lambda: self.daemon.serve_forever(.01), daemon=True).start()
        self.addCleanup(lambda: (self.daemon.shutdown(), self.daemon.server_close()))
        self.url = f"http://127.0.0.1:{self.daemon.server_port}"
        models = self.root / "models"
        models.mkdir()
        for path in local_hardware.REQUIRED_MODELS + local_hardware.HYBRID_MODELS:
            (models / Path(path).name).touch()
        hardware = local_hardware.evaluate_local_hardware(dict(gpuVendor="nvidia", vramTotalMb=24576, ramTotalGb=64))
        self.enter(patch.object(local_hardware, "get_local_hardware", return_value=hardware))
        self.enter(patch.object(local_hardware, "_output", return_value='{"ok": true}'))
        self.enter(patch.dict(os.environ, STUDIO_EDITION="pro", FEATURE_LOCAL_GPU="true", LOCAL_TELA_ENABLED="true",
                              LOCAL_TELA_URL=self.url, TELA_EXEC_MODE="serve", TELA_BIN=sys.executable, TELA_MODELS=str(models),
                              LOCAL_COMFY_IMAGE_URL="off", LOCAL_COMFY_VIDEO_URL="off", AUTODL_TOKEN=""))
        # Keep developer cloud endpoints out of these loopback-only tests.
        config_root = self.root / "config"
        config_root.mkdir()
        (config_root / "engine_config.json").write_text("{}", encoding="utf8")
        self.enter(patch.object(engine_settings, "ROOT", config_root))
        self.enter(patch.dict(os.environ, REMOTE_COMFY_PRIMARY_URL="", REMOTE_COMFY_BACKUP_URL=""))
        self.enter(patch.object(review_store, "JOBS_DIR", self.root / "jobs"))
        self.enter(patch.object(review_store, "BATCHES_DIR", self.root / "batches"))
        self.enter(patch.object(executors, "_LAST_LOCAL_LANE", None))
        self.enter(patch.object(executors, "_LAST_TELA_URL", ""))
        self.spec = dict(project_id="project", shot_id="shot", output_dir=str(self.root),
                         profile="tela_t2v_int8", prompt_zh="窗外的雨慢慢停了。", frames=72)

    def enter(self, ctx):
        value = ctx.start()
        self.addCleanup(ctx.stop)
        return value

    def test_friend_and_implicit_opt_in(self):
        _, api = self._start_test_server()
        with patch.dict(os.environ, STUDIO_EDITION="friend", FEATURE_LOCAL_GPU="false", TELA_BIN=sys.executable):
            cfg = engine_settings.load_engine_config()
            self.assertFalse(cfg["LOCAL_TELA_ENABLED"])
            self.assertNotIn("local:tela", [row["id"] for row in self._http(api, "GET", "/api/targets")[2]["targets"]])
            for path, key in [("/api/profiles?scope=all", "profiles"), ("/api/workflows", "workflows")]:
                rows = self._http(api, "GET", path)[2][key]
                self.assertEqual(len([r for r in rows if r["backend"] == "tela"]), 6)
            with self.assertRaisesRegex(compiler.CompileError, "Tela"):
                compiler.compile_shot(self.spec)
            with self.assertRaisesRegex(ValueError, "Tela"):
                tela_runner.execute({}, cfg)
        for url, binary, expected in [("", "", False), ("off", "", False), (self.url, "", True),
                                      ("", sys.executable, True)]:
            with patch.dict(os.environ, LOCAL_TELA_ENABLED="", LOCAL_TELA_URL=url, TELA_BIN=binary), patch("shutil.which", return_value=None):
                self.assertEqual(engine_settings.load_engine_config()["LOCAL_TELA_ENABLED"], expected)

    def test_compile_profiles_and_inputs(self):
        image = self.root / "参考图.png"
        image.write_bytes(b"png")
        for name, mode, refs in [("t2v", "t2v", []), ("fl2va", "i2va", [str(image)]),
                                 ("ref2va", "ref2va", [str(image) + ":0.92mp"])]:
            shot = compiler.compile_shot(dict(self.spec, profile=f"tela_{name}_int8", refs=refs, steps=4))
            s = shot["tela_spec"]
            self.assertEqual((shot["graph"], s["mode"], s["steps"], s["frames"]), ({}, mode, 4, 73))
            if refs:
                self.assertEqual(shot["input_files"][0]["sha256"], compiler._sha256_short(image))
            if mode == "ref2va":
                self.assertEqual(s["refs"], refs)
        for changes in [dict(upscale_2k=True), dict(width=800, height=601),
                        dict(profile="tela_ref2va_int8"), dict(profile="tela_fl2va_int8")]:
            with self.assertRaises(compiler.CompileError):
                compiler.compile_shot(dict(self.spec, **changes))
        match_shot = compiler.compile_shot(dict(self.spec, profile="tela_ref2va_int8", refs=[str(image)], ref_size="match"))
        self.assertEqual(match_shot["tela_spec"]["refs"], [str(image.resolve())])
        with patch.object(tela_runner, "_total_ram_gb", return_value=32.0):
            self.assertEqual(tela_runner._resolve_preload_codecs({"preload_codecs": "auto"}), "off")
        with patch.object(tela_runner, "_total_ram_gb", return_value=64.0):
            self.assertEqual(tela_runner._resolve_preload_codecs({"preload_codecs": "auto"}), "on")
        self.assertEqual(tela_runner._resolve_preload_codecs({"preload_codecs": "on"}), "on")
        with patch.object(tela_runner.os, "name", "nt"), patch.object(tela_runner, "_total_vram_mb", return_value=16376):
            self.assertEqual(tela_runner._resolve_vram_budget({"vram_budget": "auto"}), "auto")
            self.assertEqual(tela_runner._resolve_vram_budget({"vram_budget": "16gb"}), "16gb")
        with patch.object(tela_runner.os, "name", "nt"), patch.object(tela_runner, "_total_vram_mb", return_value=24564):
            self.assertEqual(tela_runner._resolve_vram_budget({"vram_budget": "auto"}), "auto")
        with patch.object(tela_runner.os, "name", "posix"), patch.object(tela_runner, "_total_vram_mb", return_value=16376):
            self.assertEqual(tela_runner._resolve_vram_budget({"vram_budget": "auto"}), "auto")
        a = compiler.compile_shot(self.spec)
        b = compiler.compile_shot(dict(self.spec, spark="off"))
        self.assertNotEqual(a["compile_hash"], b["compile_hash"])

    def test_hybrid_inputs_and_cli(self):
        image = self.root / "hybrid.png"
        image.touch()
        path = str(image)
        for profile in ("tela_hybrid_w4a8_480p", "tela_hybrid_int8_768p", "tela_hybrid_int8_1080p"):
            for refs in (dict(first_frame=path), dict(first_frame=path, last_frame=path),
                         dict(image1=path), dict(last_frame=path, image9=path)):
                shot = compiler.compile_shot(dict(self.spec, profile=profile, refs=refs))
                self.assertEqual(shot["mode"], "hybrid")
                self.assertIn("vae-video-dec=fp16", shot["tela_spec"]["quant"])
            for refs in ({}, dict(last_frame=path), [path] * 10):
                with self.assertRaises(compiler.CompileError):
                    compiler.compile_shot(dict(self.spec, profile=profile, refs=refs))
        flat = compiler.compile_shot(dict(self.spec, profile=profile, image1=path, pins=["f24"]))
        self.assertEqual(flat["tela_spec"]["refs"], [path])
        self.assertEqual(flat["tela_spec"]["pins"], "24")
        self.assertTrue(any("R16" in w for w in flat["warnings"]))
        spec = compiler.compile_shot(dict(self.spec, profile=profile, pins="f24", keyframe_until=0,
                                          refs=dict(first_frame=path, last_frame=path, image1=path)))["tela_spec"]
        with patch.object(tela_runner.subprocess, "run") as run:
            run.return_value.returncode = 0
            run.return_value.stderr = b""
            tela_runner.run_cli(spec, engine_settings.load_engine_config(), self.root / "clip.mp4")
            args = run.call_args.args[0]
            for flag, value in [("--pins", "24"), ("--keyframe-until", "0.0"), ("--first-frame", path),
                                ("--last-frame", path), ("--ref", path)]:
                self.assertEqual(args[args.index(flag) + 1], value)

    def test_hybrid_native_and_pinned_video(self):
        image = self.root / "hero.png"
        video = self.root / "room_360_ref_22f.mp4"
        image.touch()
        video.touch()
        refs = dict(video1=str(video), first_frame=str(image), last_frame=str(image),
                    image1=str(image), image2=str(image))
        for profile in ("tela_hybrid_w4a8_480p", "tela_hybrid_int8_768p", "tela_hybrid_int8_1080p"):
            base = dict(self.spec, profile=profile, refs=refs)
            with patch.object(compiler.subprocess, "check_output", return_value=b"22"):
                fast = compiler.compile_shot(base)["tela_spec"]
                self.assertEqual((fast["steps"], fast["sampler"], fast["shift"]), (6, "lcm", "12/3"))
                self.assertTrue(fast["loras"] and fast["knots"])
                self.assertEqual(fast["refs"], [str(image), str(image), str(video)])
                for overrides in (dict(no_lora=True), dict(loras=[]),
                                  dict(pins=["none", "f0"], no_lora=False, steps=6, sampler="lcm",
                                       knots="1,0", shift="12/3", ref_cache="off"),
                                  dict(pins=" none, 156 ", no_lora=True)):
                    shot = compiler.compile_shot(dict(base, **overrides))
                    spec = shot["tela_spec"]
                    self.assertEqual((shot["steps"], shot["sampler"], spec["shift"], spec["ref_cache"],
                                      spec["knots"], spec["loras"]), (20, "res_multistep", "9/3", "dna", None, []))
                    self.assertEqual(any("R15" in w for w in shot["warnings"]), "pins" in overrides)
                    for remote in (True, False):
                        payload = tela_runner.build_render_payload(spec, is_remote=remote)
                        self.assertIn("lora=none", payload["options"])
                        self.assertFalse(any("pika" in v or v.startswith("knots=") for v in payload["options"]))
                        self.assertEqual(payload["refs"][-1], str(video))
                        self.assertEqual(payload["first_frame"], str(image))
        with patch.object(compiler.subprocess, "check_output", return_value=b"46"):
            self.assertTrue(any("截尾" in w for w in compiler.compile_shot(base)["warnings"]))

    def test_hybrid_pin_syntax_and_locks(self):
        image = self.root / "hero.png"
        image.touch()
        base = dict(self.spec, profile="tela_hybrid_w4a8_480p", refs=[str(image)])
        for bad in ("-1", "1.5", "+2", "f", "x24", "none,", "none,24", [None], [True]):
            with self.assertRaisesRegex(compiler.CompileError, "pins"):
                compiler.compile_shot(dict(base, pins=bad))
        for raw in ("F0", 0, [0]):
            self.assertEqual(compiler.compile_shot(dict(base, pins=raw))["tela_spec"]["pins"], "0")
        for override in (dict(loras=["H3_speed_slider_1.1"]), dict(loras=["pika", "pdd"]),
                         dict(checkpoint="Cobijada_H3_Hybrid_int8.safetensors")):
            with self.assertRaises(compiler.CompileError):
                compiler.compile_shot(dict(base, **override))
        spec = compiler.compile_shot(dict(base, no_lora=True, steps=25, sampler="euler", shift="8/3",
                                          ref_cache="off", cfg=3.5, quant=["vae_video_enc=int8"]))["tela_spec"]
        self.assertEqual((spec["steps"], spec["sampler"], spec["shift"], spec["ref_cache"], spec["cfg"]),
                         (25, "euler", "8/3", "off", 1.0))
        for side in ("enc", "dec"):
            self.assertIn(f"vae-video-{side}=fp16", spec["quant"])
        with self.assertRaisesRegex(ValueError, "shift"):
            tela_runner.build_render_payload(dict(spec, shift="8/4"))
        replay = tela_runner.build_render_payload(dict(spec, shift="8/4", loras=["pdd"]))
        self.assertIn("shift=12/3", replay["options"])

    def test_turbo_profiles(self):
        image = self.root / "reference.png"
        image.write_bytes(b"reference")
        for tier, width, height, square in ((480, 864, 480, 640), (768, 1344, 768, 1024), (1080, 1920, 1088, 1440)):
            for aspect, dims in (("16:9", (width, height)), ("9:16", (height, width)), ("1:1", (square, square))):
                profile = f"tela_w4a8_pika_{tier}p"
                shot = compiler.compile_shot(dict(self.spec, profile=profile, refs=[str(image)], aspect=aspect))
                spec = shot["tela_spec"]
                self.assertEqual((shot["width"], shot["height"]), dims)
                self.assertEqual(spec["quant"], ["dit=w4a8", "attn-dense=fp8", "attn-sparse=fp8",
                                                 "vae-video-enc=fp16", "vae-video-dec=fp16", "text=int8"])
                self.assertEqual(spec["loras"], ["pika_h3_flex_ref2va_v1_bf16.safetensors:1.0:branch"])
                self.assertEqual(spec["knots"], "1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0")
                self.assertEqual((spec["spark"], spec["spark_warmup"], spec["spark_topk"], spec["crf"]),
                                 ("on", 0.17, 0.20, 14))

    def test_fl2va_turbo_profiles(self):
        first = self.root / "first.png"
        last = self.root / "last.png"
        first.write_bytes(b"first")
        last.write_bytes(b"last")
        first_abs, last_abs = str(first.resolve()), str(last.resolve())
        for tier, width, height, square in ((480, 864, 480, 640), (768, 1344, 768, 1024), (1080, 1920, 1088, 1440)):
            profile = f"tela_fl2va_w4a8_{tier}p"
            for aspect, dims in (("16:9", (width, height)), ("9:16", (height, width)), ("1:1", (square, square))):
                shot = compiler.compile_shot(dict(
                    self.spec, profile=profile, refs={"first_frame": first_abs, "last_frame": last_abs}, aspect=aspect,
                ))
                spec = shot["tela_spec"]
                self.assertEqual((shot["mode"], shot["width"], shot["height"], shot["steps"], shot["sampler"]),
                                 ("i2va", dims[0], dims[1], 8, "euler"))
                self.assertEqual((spec["checkpoint"], spec["shift"], spec["cfg"]),
                                 ("minimax-h3-fl2va-int4.safetensors", "6/3", 1.0))
                self.assertEqual(spec["quant"], ["dit=w4a8", "attn-dense=fp8", "attn-sparse=fp8",
                                                 "vae-video-enc=fp16", "vae-video-dec=fp16", "text=int8"])
                self.assertEqual(spec["loras"], ["minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors:1.0:branch"])
                self.assertEqual(spec["knots"], "1.0,0.976744,0.947368,0.909091,0.857143,0.782609,0.666667,0.461538,0.0")
                self.assertEqual((spec["first_frame"], spec["last_frame"], spec["refs"]), (first_abs, last_abs, []))
            first_only = compiler.compile_shot(dict(self.spec, profile=profile, refs={"first_frame": first_abs}))
            self.assertEqual((first_only["tela_spec"]["first_frame"], first_only["tela_spec"]["last_frame"]),
                             (first_abs, None))
            with self.assertRaisesRegex(compiler.CompileError, "首帧"):
                compiler.compile_shot(dict(self.spec, profile=profile, refs={"last_frame": last_abs}))
            with self.assertRaisesRegex(compiler.CompileError, "不支持槽位"):
                compiler.compile_shot(dict(self.spec, profile=profile, refs={"first_frame": first_abs, "image3": last_abs}))
        cfg = engine_settings.load_engine_config()
        shot = compiler.compile_shot(dict(
            self.spec, profile="tela_fl2va_w4a8_768p", refs={"first_frame": first_abs, "last_frame": last_abs},
        ))
        tela_runner.execute(shot, cfg)
        render = [data for route, _, data in self.daemon.calls if route == "/v1/videos"][-1]
        self.assertEqual((render["first_frame"], render["last_frame"], render["sampler"]), (first_abs, last_abs, "euler"))
        self.assertNotIn("steps", render)
        self.assertIn("shift=6/3", render["options"])
        self.assertEqual(render["model"], "minimax-h3-fl2va-int4.safetensors")
        self.assertNotIn("vram_budget", render)
        self.assertFalse(any(opt.startswith(("lora=", "quant=")) for opt in render["options"]))
        self.assertIn("minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors:1.0:branch",
                      tela_runner._command("serve", shot["tela_spec"], cfg))

    def test_ref_size_precedence_and_validation(self):
        image = self.root / "ref.png"
        image.write_bytes(b"ref")
        path = str(image.resolve())
        spec = dict(self.spec, profile="tela_w4a8_pika_480p", refs=[path])
        for value, suffix in [("match", ""), ("max", ":max"), ("1.6", ":1.6mp"),
                              ("0.92mp", ":0.92mp"), ("768x1024", ":768x1024")]:
            shot = compiler.compile_shot(dict(spec, ref_image_size=value))
            self.assertEqual(shot["tela_spec"]["refs"], [path + suffix])
        shot = compiler.compile_shot(dict(spec, refs=[path + ":match", path, path, path],
                                          ref_size="max", ref_image_size="1.6"))
        self.assertEqual(shot["tela_spec"]["refs"], [path] + [path + ":max"] * 3)
        self.assertTrue(any("max" in w for w in shot["warnings"]))
        for value in ["original", "0mp", "1280x720"]:
            with self.assertRaisesRegex(compiler.CompileError, "参考图尺寸"):
                compiler.compile_shot(dict(spec, refs=[path + ":" + value]))

    def test_ref2va_advanced_options(self):
        image = self.root / "pin.png"
        image.touch()
        base = dict(self.spec, profile="tela_w4a8_pika_480p", refs=[str(image)] * 4)
        fields = dict(steps=20, sampler="res_multistep", cfg=1.0, ref_cache="dna")
        options = dict(checkpoint="minimax-h3-hybrid-fl2va-ref2va-b25-49-int4-local.safetensors",
                       shift="9/3", guidance="zero-star", slg="10,11:scale=1.0:range=0.1..0.7",
                       ref_tokens="codec:0.2", ref_vlm_drop="on", step_cache="on", step_cache_thresh=0.08,
                       window_frames=97, window_overlap=0, window_blend="pin:0.5", window_rope="global",
                       qkv_chunk=512, ram_budget="32gb", keyframe_until=1.0)
        for pins in ("none,none,f48,f96", ["none", "none", "f48", "f96"]):
            spec = compiler.compile_shot(dict(base, pins=pins, **options, steps=25, sampler="euler", cfg=3.5, ref_cache="dna:4"))["tela_spec"]
            expected = dict(options, pins="none,none,48,96")
            with patch.object(tela_runner.subprocess, "run") as run:
                run.return_value.returncode = 0
                run.return_value.stderr = b""
                tela_runner.run_cli(spec, engine_settings.load_engine_config(), self.root / "clip.mp4")
                args = run.call_args.args[0]
            for key, value in {**expected, **fields}.items():
                flag = "--" + key.replace("_", "-")
                self.assertEqual(args[args.index(flag) + 1], str(value))
            for remote in (False, True):
                payload = tela_runner.build_render_payload(spec, is_remote=remote)
                for key, value in fields.items():
                    self.assertEqual(payload[key], value)
                for key, value in expected.items():
                    self.assertIn(key.replace("_", "-") + "=" + str(value), payload["options"])
        for invalid in (dict(keyframe_until=-0.1), dict(keyframe_until=1.1), dict(ref_vlm_drop="yes")):
            with self.assertRaises(compiler.CompileError):
                compiler.compile_shot(dict(base, **invalid))

    def test_pika_sampling_overrides(self):
        image = self.root / "ref.png"
        image.touch()
        base = dict(self.spec, profile="tela_w4a8_pika_480p", refs=[str(image)])
        for changes in (dict(steps=25), dict(knots=""), dict(no_lora=True), dict(loras=[]),
                        dict(steps=25, no_lora=True), dict(steps=25, loras=[])):
            spec = compiler.compile_shot(dict(base, **changes))["tela_spec"]
            self.assertIsNone(spec["knots"])
            payload = tela_runner.build_render_payload(spec)
            self.assertEqual(payload["steps"], changes.get("steps", 20 if not spec["loras"] else 6))
            for command in ("render", "serve"):
                args = tela_runner._command(command, spec, dict(TELA_BIN="tela"))
                self.assertNotIn("--knots", args)
                self.assertEqual(args[args.index("--steps") + 1], str(payload["steps"]))
                if "no_lora" in changes or "loras" in changes:
                    self.assertEqual([args[i+1] for i, v in enumerate(args) if v == "--lora"], ["none"])
                    self.assertEqual([v for v in payload["options"] if v.startswith("lora=")], ["lora=none"])
        shot = compiler.compile_shot(dict(base, no_lora=True, steps=25, knots="1,0.5,0"))
        self.assertEqual(shot["steps"], 2)
        self.assertNotIn("steps", tela_runner.build_render_payload(shot["tela_spec"]))

    def test_knots_exclude_steps_from_cli_and_serve(self):
        cfg = engine_settings.load_engine_config()
        for knots, count in (("", 8), ("1.0,0.5,0.0", 2)):
            shot = compiler.compile_shot(dict(self.spec, knots=knots))
            self.assertEqual(shot["steps"], count)
            command = tela_runner._command("render", shot["tela_spec"], dict(cfg, TELA_BIN="tela"))
            self.assertEqual("--steps" in command, not knots)
            tela_runner.execute(shot, cfg)
            render = [data for route, _, data in self.daemon.calls if route == "/v1/videos"][-1]
            self.assertEqual("steps" in render, not knots)
            if knots:
                self.assertIn("knots=" + knots, render["options"])

    def test_http_review_render_and_discovery(self):
        _, api = self._start_test_server()
        for route in ("/api/targets?probe=1", "/api/health"):
            rows = self._http(api, "GET", route)[2]["targets"]
            tela = next(row for row in rows if row["id"] == "local:tela")
            self.assertTrue(tela["telaReady"])
            self.assertEqual((tela["gpu"], tela["vramFreeMb"], tela["vramTotalMb"]), ("mock", 100, 200))
        code, _, batch = self._http(api, "POST", "/api/compile", self.spec)
        self.assertEqual(code, 201)
        route = "/api/batches/" + batch["batch_id"]
        self.assertEqual(self._http(api, "POST", route + "/run", {})[0], 409)
        self.assertEqual(self._http(api, "POST", route + "/approve", {})[0], 200)
        with patch.object(server, "enqueue_job", executors.run_job):
            code, _, job = self._http(api, "POST", route + "/run", {})
        self.assertEqual(code, 202)
        self.assertEqual(review_store.get_job(job["job_id"])["status"], "done")
        rec = json.loads((self.root / "shot_receipt.json").read_text(encoding="utf8"))
        self.assertEqual(Path(rec["video_path"]).read_bytes(), b"video")
        spec = compiler.compile_shot(self.spec)["tela_spec"]
        self.assertEqual((rec["actual_checkpoint"], rec["actual_quant"], rec["variant_adapted"]),
                         (spec["checkpoint"], tela_runner.video_quant(spec["quant"], None), False))
        self.assertEqual(rec["tela_metrics"], dict(wall_ms=25, frames=73, cache_hit=False))
        render_req = next(data for route, _, data in self.daemon.calls if route == "/v1/videos")
        self.assertNotIn("out", render_req)
        self.assertTrue(all(auth is None for _, auth, _ in self.daemon.calls))

    def test_video_events_fallback_and_cleanup(self):
        cfg = engine_settings.load_engine_config()
        shot = compiler.compile_shot(self.spec)
        self.assertIn("--allow-local-paths", tela_runner._command("serve", shot["tela_spec"], cfg))
        progress = []
        tela_runner.execute(shot, cfg, progress.append)
        self.assertEqual((progress[-1]["stage"], progress[-1]["percent"]), ("sampling", 42))
        self.daemon.events = b'event: progress\ndata: {"progress":33}\n\n'
        tela_runner.execute(shot, cfg, progress.append)
        self.assertEqual(progress[-1]["percent"], 33)
        replay = json.loads((self.root / "shot.json").read_text("utf8"))
        self.assertEqual(replay["prompt"], shot["tela_spec"]["prompt"])
        self.assertIn("/v1/videos/vid_test", [r for r, *_ in self.daemon.calls])
        self.daemon.events = b'event: failed\ndata: {"error":"bad input"}\n\n'
        with self.assertRaisesRegex(RuntimeError, "bad input"):
            tela_runner.execute(shot, cfg)
        self.assertEqual(sum(r == "DELETE /v1/videos/vid_test" for r, *_ in self.daemon.calls), 3)
        self.assertEqual((self.root / "shot.mp4").read_bytes(), b"video")

    def test_video_decoder_selection(self):
        cfg = engine_settings.load_engine_config()
        image = self.root / "ref.png"
        image.touch()
        shot = compiler.compile_shot(dict(self.spec, profile="tela_w4a8_pika_480p", refs=[str(image)]))
        weight = Path(cfg["TELA_MODELS"], "vae/minimax_h3_video_vae_fp16.safetensors")
        weight.parent.mkdir(exist_ok=True)
        for exists, pref, expected in [(False, "fp16", "fp16"), (True, "auto", "fp16"), (True, "int8", "fp16")]:
            if exists:
                weight.touch()
            rec = tela_runner.execute(shot, dict(cfg, TELA_VIDEO_VAE_DEC=pref))
            self.assertIn("vae-video-dec=" + expected, rec["actual_quant"])
            body = [v for r, _, v in self.daemon.calls if r == "/v1/videos"][-1]
            self.assertFalse(any(opt.startswith("quant=") for opt in body["options"]))

    def test_video_input_profiles_cli_and_upload(self):
        cfg = engine_settings.load_engine_config()
        clip = self.root / "input.mp4"
        clip.write_bytes(b"source")
        for pid, flag in [("tela_extend_w4a8", "--extend"), ("tela_dub_w4a8", "--dub"),
                          ("tela_upscale_relayvsr_2x", "-i")]:
            spec = dict(self.spec, profile=pid, input_video=str(clip), refs={"input_video": str(clip)})
            if flag == "-i":
                spec.update(prompt_zh="", upscaler="seedvr2-7b")
            shot = compiler.compile_shot(spec)
            with patch.object(tela_runner, "run_cli") as cli:
                def render(settings, config, out):
                    args = tela_runner._command("render", settings, config)
                    expected = str(clip) + (":39" if flag == "--extend" else "")
                    self.assertEqual(args[args.index(flag)+1], expected)
                    self.assertIn("sidecar", args)
                    if flag == "-i":
                        self.assertIn("seedvr2-7b", args)
                        self.assertNotIn("--checkpoint", args)
                    out.write_bytes(b"output")
                    out.with_suffix(".json").write_text("{}")
                    return {}
                cli.side_effect = render
                self.assertEqual(tela_runner.execute(shot, cfg)["exec_mode"], "cli")
                self.assertTrue((self.root / "shot.json").exists())
            tela_runner.submit_remote(shot, cfg, lambda _: None, target_url=self.url, target_slot="backup")
            body = [v for r, _, v in self.daemon.calls if r == "/tela/jobs"][-1]
            self.assertTrue(body["input_media" if flag == "-i" else flag[2:]].startswith("assets/"))
            self.assertNotIn(str(clip), str(body))

    def test_cli_prompt_file_and_loras(self):
        script = self.root / "fake.py"
        script.write_text("""import json, sys
from pathlib import Path
args = sys.argv[1:]
prompt = args[args.index('--prompt') + 1]
assert prompt.startswith('@')
loras = [args[i+1] for i, arg in enumerate(args) if arg == '--lora']
Path(args[args.index('-o')+1]).write_text(json.dumps([Path(prompt[1:]).read_text(encoding='utf8'),loras]))
print('[tela:perf] dit_ms=12.5', file=sys.stderr)
""", encoding="utf8")
        shot = compiler.compile_shot(dict(self.spec, loras=["first:1", "second:0.5"]))
        cfg = dict(engine_settings.load_engine_config(), TELA_BIN=sys.executable, TELA_EXEC_MODE="cli")
        run = tela_runner.subprocess.run
        with patch.object(tela_runner.subprocess, "run", side_effect=lambda args, **kw: run(
                [args[0], str(script), *args[1:]], **kw)):
            rec = tela_runner.execute(shot, cfg)
        self.assertEqual(json.loads(Path(rec["video_path"]).read_text()), [self.spec["prompt_zh"],
                                                                          ["none", "first:1", "second:0.5"]])
        self.assertEqual(rec["tela_metrics"]["dit_ms"], 12.5)
        self.assertTrue(Path(rec["receipt_path"]).is_file())

    def test_workflow_and_preflight(self):
        workflow = next(w for w in workflow_manager.list_workflows() if w["id"] == self.spec["profile"])
        self.assertEqual((workflow["template"], workflow["node_types"], workflow["node_count"]), (None, ["TelaEngine"], 0))
        with self.assertRaisesRegex(ValueError, "节点"):
            workflow_manager.update_workflow(workflow["id"], {"graph": {}})
        with patch.object(cloud_preflight, "fetch_object_info", side_effect=AssertionError):
            self.assertTrue(cloud_preflight.run_preflight([workflow["id"]])["ok"])
            cfg = dict(engine_settings.load_engine_config(), TELA_MODELS=str(self.root), TELA_BIN=sys.executable)
            self.assertFalse(cloud_preflight.run_preflight([workflow["id"]], target="local:tela", cfg=cfg)["ok"])
            (self.root / workflow["model_refs"][0]).touch()
            self.assertTrue(cloud_preflight.run_preflight([workflow["id"]], target="local:tela", cfg=cfg)["ok"])

    def test_managed_serve_reuse_switch_and_exit(self):
        script = self.root / "daemon.py"
        script.write_text("""from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
import sys
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{"ready":true}')
addr = sys.argv[sys.argv.index('--listen') + 1]
ThreadingHTTPServer(('127.0.0.1', int(addr.split(':')[-1])), Handler).serve_forever()
""", encoding="utf8")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            url = "http://127.0.0.1:" + str(sock.getsockname()[1])
        spec = compiler.compile_shot(self.spec)["tela_spec"]
        cfg = dict(engine_settings.load_engine_config(), TELA_BIN=sys.executable, tela_start_timeout=5)
        manager = tela_runner.TelaServerManager()
        self.addCleanup(manager.stop_managed)
        popen = tela_runner.subprocess.Popen
        with patch.object(tela_runner.subprocess, "Popen", side_effect=lambda args, **kw: popen(
                [args[0], str(script), *args[1:]], **kw)) as started:
            self.assertIsNotNone(manager.ensure(url, spec, cfg))
            first = manager.process
            self.assertIsNone(manager.ensure(url, spec, cfg))
            self.assertIsNotNone(manager.ensure(url, dict(spec, steps=7), cfg))
            self.assertIsNotNone(first.poll())
            self.assertEqual(started.call_count, 2)
            second = manager.process
            manager.stop_managed()
            self.assertIsNotNone(second.poll())

    def test_shared_gpu_handoff(self):
        cfg = dict(engine_settings.load_engine_config(), LOCAL_GPU_SHARED=True, LOCAL_COMFY_VIDEO_URL=self.url)
        video = dict(compute_target="local:video", profile="comfy", backend="remote_http")
        tela = compiler.compile_shot(self.spec)
        hold = threading.Event()
        entered_video = threading.Event()

        def collect(*args, **kwargs):
            entered_video.set()
            self.assertTrue(hold.wait(2))
            return {}

        self.enter(patch.object(executors, "update_job"))
        self.enter(patch.object(executors, "submit", return_value={}))
        self.enter(patch.object(executors, "collect", side_effect=collect))
        self.enter(patch.object(executors, "_LAST_PROFILE", {}))
        from concurrent.futures import ThreadPoolExecutor, TimeoutError
        with ThreadPoolExecutor(2) as pool:
            first = pool.submit(executors._execute, "a", video, cfg, None)
            self.assertTrue(entered_video.wait(1))
            second = pool.submit(executors._execute, "b", tela, cfg, None)
            with self.assertRaises(TimeoutError):
                second.result(timeout=.1)
            hold.set()
            first.result()
            second.result()
        executors._execute("c", video, cfg, None)
        self.assertEqual([data for route, _, data in self.daemon.calls if route == "/free"],
                         [{"unload_models": True, "free_memory": True}, None])

    def test_cloud_routing_and_friend_visibility(self):
        cfg = dict(engine_settings.load_engine_config(), REMOTE_COMFY_PRIMARY_URL=self.url,
                   REMOTE_COMFY_BACKUP_URL=self.url)
        profile = {"backend": "tela"}
        for target in ("cloud:auto", "cloud:primary", "cloud:backup"):
            self.assertEqual(compute_targets.resolve_shot_target({"target": target}, profile, cfg), target)
        for target in ("local:video", "local:image"):
            with self.assertRaisesRegex(ValueError, "不匹配"):
                compute_targets.resolve_shot_target({"target": target}, profile, cfg)
        self.assertEqual(compute_targets.resolve_target_chain({}, profile, cfg), ["local:tela", "cloud:auto"])
        cfg["LOCAL_TELA_ENABLED"] = False
        self.assertEqual(compute_targets.resolve_shot_target({}, profile, cfg), "cloud:auto")
        with patch.dict(os.environ, STUDIO_EDITION="friend", REMOTE_COMFY_PRIMARY_URL=self.url):
            _, api = self._start_test_server()
            for path, key in (("/api/workflows", "workflows"), ("/api/profiles?scope=all", "profiles")):
                rows = self._http(api, "GET", path)[2][key]
                self.assertFalse(any(r["backend"] == "tela" and not r["enabled"] for r in rows))
            with self.assertRaises(compiler.CompileError):
                compiler.compile_shot(self.spec)

    def test_remote_native_percentage(self):
        cfg = dict(engine_settings.load_engine_config(), poll_interval=0)
        shot = compiler.compile_shot(self.spec)
        self.daemon.states = ["preparing", dict(status="rendering", stage="sampling", progress=7)]
        events = []
        tela_runner.collect_remote(shot, cfg, dict(tela_job_id="job", base_url=self.url, endpoint_slot="test"),
                                   events.append)
        self.assertIn(("sampling", 7), [(e["stage"], e["percent"]) for e in events])

    def test_cloud_async_media_and_recovery(self):
        first, last = self.root / "first.png", self.root / "last.png"
        first.write_bytes(b"first")
        last.write_bytes(b"last")
        cfg = dict(engine_settings.load_engine_config(), poll_interval=0, REMOTE_COMFY_TOKEN="test")
        for profile, refs in (("tela_w4a8_pika_480p", [str(first) + ":0.92mp"]),
                              ("tela_fl2va_w4a8_480p", {"first_frame": str(first), "last_frame": str(last)})):
            self.daemon.calls.clear()
            shot = compiler.compile_shot(dict(self.spec, profile=profile, refs=refs))
            bindings, stages = [], []
            self.daemon.states = ["retry", "queued", "preparing", "rendering"]
            with patch.object(tela_runner, "_resolve_vram_budget", side_effect=AssertionError):
                tela_runner.submit_remote(shot, cfg, bindings.append, target_url=self.url, target_slot="backup",
                                          progress_cb=lambda state: stages.append(state["stage"]))
            self.assertEqual([b["phase"] for b in bindings], ["submitting", "submitted"])
            with patch.object(executors, "update_job", side_effect=lambda _, update:
                              stages.append(update["progress"]["stage"]) if "progress" in update else None):
                receipt = executors._execute("restored", shot, cfg, json.loads(json.dumps(bindings[-1])))
            self.assertEqual((receipt["exec_mode"], receipt["is_local"], receipt["endpoint_slot"]),
                             ("remote_gateway", False, "backup"))
            self.assertEqual(Path(receipt["video_path"]).read_bytes(), b"remote video")
            self.assertEqual(json.loads(Path(receipt["receipt_path"]).read_text("utf8")), receipt)
            self.assertEqual(stages, ["uploading", "submitting", "queued", "preparing", "rendering", "downloading", "done"])
            posts = [data for route, _, data in self.daemon.calls if route == "/tela/jobs"]
            self.assertEqual(len(posts), 1)
            self.assertNotIn("out", posts[0])
            uploads = [data for route, _, data in self.daemon.calls if route == "/tela/upload"]
            self.assertTrue(all(b'name="file"' in data for data in uploads))
            if isinstance(refs, list):
                self.assertEqual(posts[0]["refs"], ["assets/1:0.92mp"])
            else:
                self.assertEqual((posts[0]["first_frame"], posts[0]["last_frame"]), ("assets/1", "assets/2"))
            self.assertTrue(all(auth == "Bearer test" for _, auth, _ in self.daemon.calls))

    def test_cloud_failover_submission_boundary(self):
        shot = dict(compiler.compile_shot(self.spec), compute_target="cloud:auto")
        with socket.socket() as offline:
            offline.bind(("127.0.0.1", 0))
            cfg = dict(engine_settings.load_engine_config(), REMOTE_COMFY_PRIMARY_URL=f"http://127.0.0.1:{offline.getsockname()[1]}",
                       REMOTE_COMFY_BACKUP_URL=self.url)
            with patch.object(executors, "update_job"):
                receipt = executors._execute("fallback", shot, cfg, None)
        self.assertEqual(receipt["endpoint_slot"], "backup")
        cfg["REMOTE_COMFY_PRIMARY_URL"] = self.url
        self.daemon.calls.clear()
        self.daemon.submit_status = 503
        with patch.object(executors, "update_job") as update:
            with self.assertRaises(executors.SubmissionUncertain):
                executors._execute("uncertain", shot, cfg, None)
            binding, = [call.args[1]["remote"] for call in update.call_args_list if "remote" in call.args[1]]
            with self.assertRaises(executors.SubmissionUncertain):
                executors._execute("restored", shot, cfg, binding)
        self.assertEqual([route for route, _, _ in self.daemon.calls], ["/tela/health", "/tela/jobs"])

    def test_unready_gateway_skips_upload_and_expires_on_idle(self):
        from test_pro_and_concurrency import FakeCloud
        from autodl_power import AutodlPowerManager
        rejected = ThreadingHTTPServer(("127.0.0.1", 0), MockTela)
        rejected.calls = []
        rejected.health = {"ok": True, "available": False}
        threading.Thread(target=lambda: rejected.serve_forever(.01), daemon=True).start()
        self.addCleanup(lambda: (rejected.shutdown(), rejected.server_close()))
        cloud = FakeCloud({"q": f"http://127.0.0.1:{rejected.server_port}", "p": self.url})
        clock = [0.0]
        manager = AutodlPowerManager(client_factory=lambda *_: cloud, probe_ready_fn=lambda *_: True,
                                     probe_queue_busy_fn=lambda *_: False, monotonic_fn=lambda: clock[0])
        cfg = dict(engine_settings.load_engine_config(), LOCAL_TELA_ENABLED=False,
                   AUTODL_TOKEN="test", AUTODL_PRIMARY_INSTANCE_UUID="p",
                   AUTODL_BACKUP_INSTANCE_UUID="q", AUTODL_PREFERRED_SLOT="backup",
                   AUTODL_IDLE_SHUTDOWN_MINUTES=1)
        ref = self.root / "ref.png"
        ref.write_bytes(b"image")
        shot = compiler.compile_shot(dict(self.spec, profile="tela_w4a8_pika_1080p", refs=[str(ref)]))
        with patch.object(executors, "AUTODL_MANAGER", manager), patch.object(executors, "update_job"):
            receipt = executors._execute("failover", shot, cfg, None)
        self.assertEqual(cloud.wakes, ["q", "p"])
        self.assertEqual(receipt["endpoint_slot"], "primary")
        self.assertEqual([path for path, _, _ in rejected.calls], ["/tela/health"])
        self.assertFalse(manager._pool(cfg)["backup"].error_hold)
        clock[0] += 60
        self.assertTrue(manager.check_idle_shutdown(cfg, has_active_jobs_fn=lambda: False))
        self.assertIn("q", cloud.stops)

    def test_cloud_preflight_and_target_probe(self):
        cfg = dict(engine_settings.load_engine_config(), REMOTE_COMFY_PRIMARY_URL=self.url)
        profile = "tela_hybrid_w4a8_480p"
        settings = compiler.load_profiles(include_disabled=True)[profile]["tela"]
        models = dict(diffusion_models=[settings["checkpoint"]], loras=[settings["loras"][0].split(":")[0]],
                      vae=["minimax_h3_audio_vae_fp32.safetensors", "minimax_h3_video_vae_fp16.safetensors"],
                      text_encoders=["qwen3vl_32b_minimax_h3_int8_convrot.safetensors"])
        self.daemon.health["models"] = models

        def preflight():
            return cloud_preflight.run_preflight([profile], target="cloud:primary", cfg=cfg)["results"][0]

        def probe():
            return next(r for r in compute_targets.list_compute_targets(cfg, probe=True)["targets"]
                        if r["id"] == "cloud:primary")

        self.assertTrue(preflight()["ok"])
        row = probe()
        self.assertTrue(row["telaReady"] and row["telaAvailable"] and row["telaBusy"])
        models["vae"].pop()
        models["diffusion_models"].clear()
        self.assertEqual({m["field"] for m in preflight()["missing_models"]}, {"vae", "diffusion_models"})
        self.daemon.health_status = 404
        self.assertEqual(preflight()["missing_nodes"][0]["class_type"], "TelaGateway(/tela/health)")
        row = probe()
        self.assertFalse(row["telaReady"] or row["telaAvailable"])

    def test_v0522_real_gpu_regression_guards(self):
        nested_vae = self.root / "models/vae/RelayVSR/relayvsr_flash_vae_x2_fp32.safetensors"
        nested_vae.parent.mkdir(parents=True, exist_ok=True)
        nested_vae.touch()
        self.assertEqual(
            tela_runner.resolve_upscaler_arg("relayvsr", str(self.root / "models")),
            f"relayvsr:vae={nested_vae}",
        )
        self.assertEqual(tela_runner.resolve_extend_arg(r"E:\clips\a.mp4"), r"E:\clips\a.mp4:39")
        self.assertEqual(tela_runner.resolve_extend_arg(r"E:\clips\a.mp4:90"), r"E:\clips\a.mp4:90")
        self.assertEqual(tela_runner.resolve_extend_arg(r"E:\clips\a.mp4:soft"), r"E:\clips\a.mp4:soft")
        out = self.root / "http_filter.mp4"
        tela_runner.video_job(
            self.url,
            {"prompt": "hi", "options": ["checkpoint=m.safetensors", "quant=dit=w4a8", "lora=none", "shift=12/3"]},
            out,
            lambda *_: None,
        )
        body = [v for r, _, v in self.daemon.calls if r == "/v1/videos"][-1]
        self.assertEqual(body["model"], "m.safetensors")
        self.assertEqual(body["options"], ["shift=12/3"])
