import base64
import hashlib
import io
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "engine/src"))
import comfy_progress
import compute_targets
import engine_settings
import remote_http_runner as runner


class LocalGpuFeatureTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def test_feature_flag_defaults_and_overrides(self):
        self.enterContext(patch.object(compute_targets, "_comfy_get_json", return_value=(503, None)))
        def local_nodes(cfg):
            listing = compute_targets.list_compute_targets(cfg)
            return listing["features"]["localGpu"], [n for n in listing["targets"] if n["kind"] == "local"]

        for edition in ("friend", "pro"):
            cfg = {"STUDIO_EDITION": edition}
            for flags in ({}, {"FEATURE_LOCAL_GPU": ""}, {"FEATURE_LOCAL_GPU": True}):
                enabled, nodes = local_nodes({**cfg, **flags})
                self.assertTrue(enabled)
                self.assertEqual([n["id"] for n in nodes], ["local:video", "local:image", "local:tela"])
                self.assertFalse(nodes[-1]["available"])
                self.assertTrue(nodes[-1]["disabledReason"])
            self.assertEqual(compute_targets.local_url(cfg, "local:video"), "http://127.0.0.1:8188")
            for flag in (False, "false", "0", "no", "off"):
                disabled = dict(cfg, FEATURE_LOCAL_GPU=flag)
                self.assertEqual(local_nodes(disabled), (False, []))
                self.assertEqual(compute_targets.local_url(disabled, "local:video"), "")
        friend_on = dict(STUDIO_EDITION="friend", LOCAL_COMFY_IMAGE_URL="http://127.0.0.1:8189")
        route = compute_targets.resolve_shot_target
        cloud = dict(friend_on, REMOTE_COMFY_PRIMARY_URL="https://example.invalid")
        self.assertEqual(route({"compute_target": "local:image"}, {}, cloud), "local:image")
        self.assertEqual(route({"media_type": "image"}, {}, friend_on), "local:image")
        with self.assertRaises(ValueError):
            route({"compute_target": "local:image"}, {}, dict(friend_on, FEATURE_LOCAL_GPU=False))

    def test_friend_local_tela_uses_feature_switch_and_opt_out(self):
        (self.root / "engine_config.json").write_text("{}")
        self.enterContext(patch.object(engine_settings, "ROOT", self.root))
        self.enterContext(patch.object(compute_targets, "_comfy_get_json", return_value=(503, None)))
        self.enterContext(patch.dict(os.environ, {"FEATURE_LOCAL_GPU": "true", "STUDIO_EDITION": "friend",
                                                 "TELA_BIN": sys.executable}, clear=True))
        self.enterContext(patch("shutil.which", return_value=None))
        cfg = engine_settings.load_engine_config()
        self.assertTrue(cfg["LOCAL_TELA_ENABLED"])
        self.assertTrue(compute_targets.tela_available(dict(cfg, LOCAL_TELA_URL="")))
        def lanes(cfg):
            return [row["id"] for row in compute_targets.list_compute_targets(cfg)["targets"] if row["kind"] == "local"]
        self.assertEqual(lanes(cfg), ["local:video", "local:image", "local:tela"])
        for flags in ({"FEATURE_LOCAL_GPU": "false"}, {"LOCAL_TELA_ENABLED": "off"}, {"LOCAL_TELA_URL": "disabled"}):
            with patch.dict(os.environ, flags):
                cfg = engine_settings.load_engine_config()
                self.assertFalse(cfg["LOCAL_TELA_ENABLED"])
                self.assertEqual((cfg["TELA_BIN"], cfg["LOCAL_TELA_URL"]), ("", ""))
                self.assertEqual(lanes(cfg), ["local:video", "local:image", "local:tela"] if cfg["FEATURE_LOCAL_GPU"] else [])
        with patch.dict(os.environ, TELA_BIN=""), patch("shutil.which", return_value=sys.executable):
            self.assertTrue(engine_settings.load_engine_config()["LOCAL_TELA_ENABLED"])

    def make_cli(self):
        scripts = self.root / "scripts"
        scripts.mkdir()
        for name in ("studio.mjs", "shared.mjs"):
            shutil.copy(ROOT / "scripts" / name, scripts)
        shutil.copytree(ROOT / "scripts/lib", scripts / "lib")
        shutil.copy(ROOT / ".env.example", self.root)
        subprocess.run(["git", "init", "-q"], cwd=self.root, check=True)

    def cli(self, *args, ok=True):
        result = subprocess.run(["node", "scripts/studio.mjs", *args], cwd=self.root,
                                capture_output=True, encoding="utf8")
        self.assertEqual(result.returncode, 0 if ok else 1, result.stdout + result.stderr)
        return result.stdout

    def test_release_check_with_tela_profiles(self):
        self.make_cli()
        shutil.copytree(ROOT / "engine/profiles", self.root / "engine/profiles")
        self.assertIn("tela_hybrid_w4a8_480p", self.cli("release-check"))

    def test_release_guards_friend_local_default(self):
        self.make_cli()
        profiles = self.root / "engine/profiles"
        profiles.mkdir(parents=True)
        (profiles / "test.api.json").write_text("{}")
        profile = profiles / "test.profile.json"
        data = dict(default_target="local:video", template="test.api.json")
        profile.write_text(json.dumps(data))
        self.assertIn("[拦截]", self.cli("release-check", ok=False))
        profile.write_text(json.dumps(dict(data, enabled=False)))
        self.cli("release-check")


def frame(opcode, data, final=True):
    header = bytes([opcode | (128 if final else 0)])
    if len(data) < 126:
        return header + bytes([len(data)]) + data
    if len(data) < 65536:
        return header + bytes([126]) + struct.pack(">H", len(data)) + data
    return header + bytes([127]) + struct.pack(">Q", len(data)) + data


class ProgressTests(unittest.TestCase):
    def test_fragmented_extended_frames_binary_preview_ping_and_close(self):
        data = json.dumps({"text": "x" * 65540}).encode()
        wire = (frame(2, b"x" * 1000) + frame(1, data[:150], False) + frame(9, b"ping")
                + frame(0, data[150:200], False) + frame(0, data[200:] + b" " * 500) + frame(8, b""))
        sent = []
        self.assertEqual(list(comfy_progress.messages(io.BytesIO(wire), sent.append)), [json.loads(data)])
        self.assertEqual(sent[0][:2], bytes([138, 132]))
        mask = sent[0][2:6]
        self.assertEqual(bytes(x ^ mask[i] for i, x in enumerate(sent[0][6:])), b"ping")
        with self.assertRaises(EOFError):
            list(comfy_progress.messages(io.BytesIO(frame(1, data)[:-1]), sent.append))

    def test_queue_polling_after_refused_upgrade(self):
        self.exercise(ws=False)

    def test_submit_collect_with_authenticated_websocket(self):
        self.exercise(ws=True)

    def exercise(self, ws):
        sampling = threading.Event()
        events = []
        posts = []
        ws_requests = []
        poll_count = []
        def record(state):
            events.append(state)
            if state["stage"] == "decoding":
                sampling.set()

        class Endpoint(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, data, status=200):
                body = data if isinstance(data, bytes) else json.dumps(data).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):
                body = self.rfile.read(int(self.headers["Content-Length"]))
                if self.path.endswith("/upload/image"):
                    return self.reply(dict(name="img.png", subfolder="test"))
                posts.append(json.loads(body))
                self.reply(dict(prompt_id="p"))

            def do_GET(self):
                if self.path.startswith("/proxy/ws?"):
                    ws_requests.append((self.headers.get("Authorization"), parse_qs(urlsplit(self.path).query)))
                    if not ws:
                        return self.reply({}, 403)
                    key = self.headers["Sec-WebSocket-Key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
                    self.send_response(101)
                    self.send_header("Upgrade", "websocket")
                    self.send_header("Connection", "Upgrade")
                    self.send_header("Sec-WebSocket-Accept", base64.b64encode(hashlib.sha1(key.encode()).digest()).decode())
                    self.end_headers()
                    for kind, data in [("execution_start", {}), ("executing", {"node": "2"}),
                                       ("progress", dict(node="2", value=2, max=8)),
                                       ("progress_state", dict(nodes={"2": dict(state="running", value=8, max=8)})),
                                       ("executing", {"node": "3"})]:
                        event = dict(type=kind, data=dict(data, prompt_id="p"))
                        self.wfile.write(frame(1, json.dumps(event).encode()))
                    self.wfile.write(frame(8, b""))
                elif self.path == "/proxy/history/p":
                    poll_count.append(1)
                    if (not ws and len(poll_count) <= 2) or (ws and not sampling.wait(2)):
                        return self.reply({})
                    self.reply({"p": dict(status=dict(completed=True), outputs={"4": {"images": [dict(filename="a.png")]}})})
                elif self.path == "/proxy/queue":
                    rows = [[1, "other"], [2, "p"]]
                    self.reply(dict(queue_pending=rows) if len(poll_count) == 1 else dict(queue_running=rows[1:]))
                else:
                    self.reply(b"img")

        server = ThreadingHTTPServer(("127.0.0.1", 0), Endpoint)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        url = f"http://127.0.0.1:{server.server_port}/proxy"
        cfg = dict(REMOTE_COMFY_PRIMARY_URL=url, REMOTE_COMFY_TOKEN="test", poll_interval=0.02 if ws else 1, job_timeout=5)
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp, "input.png")
            source.write_bytes(b"image")
            shot = dict(graph={"1": dict(inputs=dict(image="")), "2": dict(class_type="KSampler"),
                               "3": dict(class_type="VAEDecode")}, input_files=[dict(node_id="1", source_path=str(source))],
                        output_dir=tmp, media_type="image", shot_id="a", project_id="test", profile="test",
                        compile_hash="test", frames=1, fps=1, seed=1, prompt_zh="test", width=1, height=1)
            bindings = []
            binding = runner.submit(shot, cfg, bindings.append, progress_cb=record)
            receipt = runner.collect(shot, cfg, binding, progress_cb=record)
            self.assertEqual(Path(receipt["image_path"]).read_bytes(), b"img")
        client = posts[0]["client_id"]
        self.assertTrue(all(b["client_id"] == client for b in bindings))
        self.assertEqual(ws_requests, [("Bearer test", {"clientId": [client]})])
        stages = [e["stage"] for e in events]
        self.assertEqual(stages[:3], ["uploading", "submitting", "queued"])
        self.assertEqual(stages[-2:], ["downloading", "done"])
        self.assertIn("running", stages)
        self.assertEqual(events[-1]["percent"], 100)
        self.assertEqual(sorted(e["percent"] for e in events), [e["percent"] for e in events])
        for event in events:
            self.assertEqual(set(event), set("stage label message percent current_step total_steps node_type queue_position elapsed_sec".split()))
        if ws:
            steps = [(e["current_step"], e["total_steps"], e["percent"]) for e in events if e["current_step"]]
            self.assertEqual(steps, [(2, 8, 41), (8, 8, 88)])
            self.assertIn("VAEDecode", [e["node_type"] for e in events if e["stage"] == "decoding"])
        else:
            self.assertIn(2, [e["queue_position"] for e in events])

