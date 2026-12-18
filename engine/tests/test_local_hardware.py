"""Offline checks for local capability, discovery, routing and API availability."""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import test_profile_schema as fixtures
import compiler
import compute_targets
import engine_settings
import local_hardware as hw
import server
import tela_runner


def report(vram: int = 16384, ram: float = 32, **changes: object) -> hw.LocalHardwareReport:
    probe = dict(platform="win32", gpuVendor="nvidia", gpuName="测试显卡", computeCap=8.6,
                 vramTotalMb=vram, vramFreeMb=512, ramTotalGb=ram)
    return hw.evaluate_local_hardware({**probe, **changes})


class CapabilityTests(unittest.TestCase):
    def test_tier_boundaries_and_windows_budgets(self) -> None:
        cases = [
            (9800, 22, "tier_480p_offload", 1, "moderate", "8gb"),
            (11499, 64, "tier_480p_offload", 1, "moderate", "8gb"),
            (11500, 22, "tier_480p_offload", 1, "moderate", "8gb"),
            (13499, 28.99, "tier_480p_offload", 1, "moderate", "8gb"),
            (11500, 29, "tier_768p_offload", 2, "moderate", "8gb"),
            (13499, 64, "tier_768p_offload", 2, "moderate", "8gb"),
            (13500, 22, "tier_768p_offload", 2, "moderate", "auto"),
            (24576, 28.99, "tier_768p_offload", 2, "moderate", "auto"),
            (13500, 29, "tier_16gb_sweetspot", 3, "light", "auto"),
            (21999, 32, "tier_16gb_sweetspot", 3, "light", "auto"),
            (22000, 29, "tier_24gb_full", 3, "none", "auto"),
            (24576, 64, "tier_24gb_full", 3, "none", "auto"),
        ]
        for vram, ram, tier, count, offload, budget in cases:
            with self.subTest(vram=vram, ram=ram):
                data = report(vram, ram)
                resolutions = ["480p", "768p", "1080p"][:count]
                self.assertTrue(data["localRunnable"])
                self.assertEqual(data["tier"], tier)
                self.assertEqual(data["supportedResolutions"], resolutions)
                self.assertEqual(data["maxResolution"], resolutions[-1])
                self.assertEqual((data["offloadLevel"], data["recommendedVramBudget"]), (offload, budget))
                linux = report(vram, ram, platform="linux", computeCap=None)
                self.assertEqual((linux["tier"], linux["recommendedVramBudget"]), (tier, "auto"))

    def test_unsupported_gpus_and_host_memory(self) -> None:
        for data in (report(8192), report(9799), report(ram=16), report(ram=21.99),
                     report(computeCap=8.5), report(gpuVendor="amd"),
                     report(platform="darwin", gpuVendor="apple"), report(gpuVendor="unknown")):
            with self.subTest(data=data):
                self.assertFalse(data["localRunnable"])
                self.assertEqual((data["tier"], data["maxResolution"], data["supportedResolutions"]),
                                 ("unsupported", "none", []))
                self.assertEqual((data["offloadLevel"], data["recommendedVramBudget"]), ("unsupported", "auto"))
                for text in ("测试显卡", str(data["vramTotalMb"]), f"{data['ramTotalGb']:g}",
                             "NVIDIA RTX 30xx", "sm_86+", "10 GB", "24 GB"):
                    self.assertIn(text, data["reason"])

    def test_nvidia_and_system_memory_probes(self) -> None:
        def memory_status(pointer):
            pointer._obj.total = 32 * 1024 ** 3
            return 1

        kernel = SimpleNamespace(GlobalMemoryStatusEx=memory_status)
        with patch.object(sys, "platform", "win32"), patch.object(
                hw.ctypes, "windll", SimpleNamespace(kernel32=kernel), create=True), patch.object(
                hw, "_output", return_value="RTX 4060, 8192, 3130, 8.9\nRTX 4090, 24576, 8000, 8.9") as command:
            data = hw.probe_local_hardware()
            command.assert_called_once_with("nvidia-smi", "--query-gpu=name,memory.total,memory.free,compute_cap",
                                            "--format=csv,noheader,nounits")
            self.assertEqual((data["gpuName"], data["vramTotalMb"], data["vramFreeMb"]), ("RTX 4060", 8192, 3130))
            self.assertEqual((data["computeCap"], data["ramTotalGb"]), (8.9, 32))
        with patch.object(sys, "platform", "linux"), patch.object(
                Path, "read_text", return_value="MemTotal:       25165824 kB\n"), patch.object(
                hw, "_output", return_value="RTX, 12288, 123, N/A"):
            data = hw.probe_local_hardware()
            self.assertEqual((data["ramTotalGb"], data["computeCap"], data["gpuVendor"]), (24, None, "nvidia"))
            self.assertEqual(hw.evaluate_local_hardware(data)["maxResolution"], "480p")

    def test_apple_and_absent_tools(self) -> None:
        display = {"SPDisplaysDataType": [{"sppci_model": "Apple M4"}]}
        with patch.object(sys, "platform", "darwin"), patch.object(
                hw, "_output", side_effect=[str(32 * 1024 ** 3), json.dumps(display)]):
            data = hw.probe_local_hardware()
            self.assertEqual((data["gpuVendor"], data["ramTotalGb"]), ("apple", 32))
            self.assertFalse(hw.evaluate_local_hardware(data)["localRunnable"])
        with patch.object(hw.subprocess, "check_output", side_effect=FileNotFoundError), patch.object(
                hw, "total_ram_gb", return_value=32):
            self.assertFalse(hw.evaluate_local_hardware(hw.probe_local_hardware())["localRunnable"])

    def test_hardware_cache_and_probe_refresh(self) -> None:
        self.addCleanup(hw._hardware.cache_clear)
        with patch.object(hw, "probe_local_hardware", side_effect=[report(8192), report()]) as probe, patch.object(
                hw.time, "monotonic", return_value=1):
            self.assertFalse(hw.get_local_hardware(refresh=True)["localRunnable"])
            self.assertFalse(hw.get_local_hardware()["localRunnable"])
            self.assertEqual(probe.call_count, 1)
            self.assertTrue(hw.get_local_hardware(refresh=True)["localRunnable"])

    def test_runner_budget_thresholds_and_manual_override(self) -> None:
        for total, budget in [(9799, "auto"), (9800, "8gb"), (12288, "8gb"), (12999, "8gb"),
                              (13000, "8gb"), (13499, "8gb"), (13500, "auto"), (17500, "auto"), (17501, "auto"), (24576, "auto")]:
            with self.subTest(total=total), patch.object(tela_runner.os, "name", "nt"), patch.object(
                    tela_runner, "_total_vram_mb", return_value=total):
                self.assertEqual(tela_runner._resolve_vram_budget({}), budget)
                self.assertEqual(tela_runner._resolve_vram_budget({"vram_budget": "6gb"}), "6gb")
        with patch.object(tela_runner.os, "name", "posix"), patch.object(
                tela_runner, "_total_vram_mb", side_effect=AssertionError):
            self.assertEqual(tela_runner._resolve_vram_budget({"vram_budget": "auto"}), "auto")


class DiscoveryTests(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        engine = self.root / "engine"
        engine.mkdir()
        (engine / "engine_config.json").write_text("{}")
        self.enterContext(patch.object(engine_settings, "ROOT", engine))
        self.enterContext(patch.dict(os.environ, {"HOME": str(self.root), "USERPROFILE": str(self.root)}, clear=True))
        self.which = self.enterContext(patch("shutil.which", return_value=None))

    def test_features_in_both_editions(self) -> None:
        for edition in ("friend", "pro"):
            os.environ["STUDIO_EDITION"] = edition
            for flag in (None, "", "  ", "true", "false", "0", "NO", "off"):
                with self.subTest(edition=edition, flag=flag):
                    if flag is None:
                        os.environ.pop("FEATURE_LOCAL_GPU", None)
                    else:
                        os.environ["FEATURE_LOCAL_GPU"] = flag
                    cfg = engine_settings.load_engine_config()
                    enabled = flag in (None, "", "  ", "true")
                    self.assertIs(cfg["FEATURE_LOCAL_GPU"], enabled)
                    self.assertEqual(cfg["LOCAL_COMFY_VIDEO_URL"], "http://127.0.0.1:8188" if enabled else "")
                    self.assertEqual(cfg["LOCAL_COMFY_IMAGE_URL"], "http://127.0.0.1:8189" if enabled else "")

    def test_tela_discovery_precedence(self) -> None:
        self.which.return_value = "path-tela"
        cfg = engine_settings.load_engine_config()
        self.assertEqual((cfg["TELA_BIN"], cfg["TELA_MODELS"]), ("path-tela", ""))
        binary = self.root / ".studio-tools/tela/bin" / ("tela.exe" if os.name == "nt" else "tela")
        binary.parent.mkdir(parents=True)
        binary.touch()
        for path in (".studio-tools/tela-models", "ComfyUI/models", ".tela/models"):
            directory = self.root / path
            directory.mkdir(parents=True)
            cfg = engine_settings.load_engine_config()
            self.assertEqual((cfg["TELA_BIN"], cfg["TELA_MODELS"]), (str(binary), str(directory)))
        with patch.dict(os.environ, TELA_BIN="explicit", TELA_MODELS="custom"):
            cfg = engine_settings.load_engine_config()
            self.assertEqual((cfg["TELA_BIN"], cfg["TELA_MODELS"]), ("explicit", "custom"))

    def test_missing_models_doctor_and_cache_refresh(self) -> None:
        models = self.root / "models"
        cfg = dict(LOCAL_TELA_ENABLED=True, TELA_BIN=sys.executable, TELA_MODELS=str(models))
        for path in hw.BASE_MODELS:
            asset = models / path
            asset.parent.mkdir(exist_ok=True, parents=True)
            asset.touch()
        with patch.object(hw, "_output", return_value='{"ok":true}') as doctor, patch.object(
                hw.time, "monotonic", return_value=1):
            status = hw.get_local_tela_status(cfg)
            self.assertTrue(status["binaryReady"] and status["doctorOk"])
            self.assertFalse(status["modelsReady"])
            self.assertEqual(status["missingModels"], list(hw.REF2VA_MODELS + hw.FL2VA_MODELS))
            nested = models / "nested"
            nested.mkdir()
            for path in status["missingModels"]:
                (nested / Path(path).name).touch()
            self.assertEqual(hw.get_local_tela_status(cfg), status)
            doctor.assert_called_once_with(sys.executable, "doctor", "--json", "--models", str(models))
            self.assertTrue(hw.get_local_tela_status(cfg, refresh=True)["modelsReady"])
        with patch.object(hw, "_output", return_value="invalid"):
            self.assertFalse(hw.get_local_tela_status(cfg, refresh=True)["doctorOk"])

    def test_zero_token_fallback_requires_explicit_or_reachable_url(self) -> None:
        for kind, port in (("video", 8188), ("image", 8189)):
            profile = dict(backend="remote_http", kind=kind, target_chain=["cloud:auto"])
            key = f"LOCAL_COMFY_{kind.upper()}_URL"
            url = f"http://127.0.0.1:{port}"
            cfg = engine_settings.load_engine_config()
            with patch.object(compute_targets, "_comfy_get_json", return_value=(503, None)) as probe:
                with self.assertRaisesRegex(ValueError, r"云端 Token.*ComfyUI.*8188/8189.*本机 Tela"):
                    compute_targets.resolve_target_chain({}, profile, cfg)
                probe.assert_called_once_with(url, "/system_stats", {}, timeout=1)
                probe.return_value = (200, {})
                self.assertEqual(compute_targets.resolve_target_chain({}, profile, cfg), ["local:" + kind])
            with patch.dict(os.environ, {key: url}), patch.object(
                    compute_targets, "_comfy_get_json", side_effect=AssertionError):
                explicit = engine_settings.load_engine_config()
                self.assertEqual(compute_targets.resolve_target_chain({}, profile, explicit), ["local:" + kind])
                os.environ[key] = "off"
                with self.assertRaises(ValueError):
                    compute_targets.resolve_target_chain({}, profile, engine_settings.load_engine_config())


class AvailabilityTests(unittest.TestCase):
    _http = fixtures.ProfileSchemaTests._http
    _start_test_server = fixtures.ProfileSchemaTests._start_test_server

    def setUp(self) -> None:
        self.models = Path(self.enterContext(tempfile.TemporaryDirectory()))
        for path in hw.REQUIRED_MODELS + hw.HYBRID_MODELS:
            (self.models / Path(path).name).touch()
        self.cfg = dict(STUDIO_EDITION="friend", port=8199, LOCAL_TELA_ENABLED=True, TELA_BIN=sys.executable,
                        LOCAL_TELA_URL="http://127.0.0.1:8765", TELA_MODELS=str(self.models))
        self.enterContext(patch.dict(os.environ, H3_ALLOW_WEAK_LOCAL_GPU="0", H3_SHOW_ALL_PROFILES="0"))
        self.enterContext(patch.object(compiler, "load_engine_config", return_value=self.cfg))
        self.enterContext(patch.object(server, "load_engine_config", return_value=self.cfg))
        self.hardware = self.enterContext(patch.object(hw, "get_local_hardware", return_value=report(10240)))
        self.enterContext(patch.object(hw, "_output", return_value='{"ok":true}'))
        self.enterContext(patch.object(compute_targets, "_comfy_get_json", return_value=(503, None)))
        self.enterContext(patch.object(compute_targets, "_LOCAL_PROBE_CACHE", {}))
        self.enterContext(patch.object(compute_targets, "_TELA_CACHE", {}))
        self.profiles = compiler.load_profiles()
        self.low = self.profiles["tela_hybrid_w4a8_480p"]
        self.high = self.profiles["tela_hybrid_int8_1080p"]

    def test_default_profile_in_both_editions(self) -> None:
        for edition in ("friend", "pro"):
            cfg = dict(self.cfg, STUDIO_EDITION=edition)
            self.hardware.return_value = report(10240)
            self.assertEqual(compiler.default_video_profile_id(self.profiles, cfg), self.low["id"])
            for flag in ({"FEATURE_LOCAL_GPU": False}, {"LOCAL_TELA_ENABLED": False}):
                self.assertEqual(compiler.default_video_profile_id(self.profiles, {**cfg, **flag}), "tela_hybrid_w4a8_480p")
            self.hardware.return_value = report(8192)
            self.assertEqual(compiler.default_video_profile_id(self.profiles, cfg), "tela_hybrid_w4a8_480p")

    def test_hardware_gate_for_manifests_and_compiled_shots(self) -> None:
        route = compute_targets.resolve_target_chain
        explicit = {"compute_target": "local:tela"}
        self.assertEqual(route({}, self.low, self.cfg), ["local:tela"])
        compiled = dict(profile=self.high["id"], backend="tela", width=1440, height=1440)
        for profile in (self.high, compiled):
            for shot in ({}, explicit):
                with self.assertRaisesRegex(ValueError, "最高支持 480p.*1080p"):
                    route(shot, profile, self.cfg)
        self.hardware.return_value = report(8192)
        with self.assertRaisesRegex(ValueError, "sm_86"):
            route(explicit, self.low, self.cfg)
        with patch.dict(os.environ, H3_ALLOW_WEAK_LOCAL_GPU="1"):
            self.assertEqual(route(explicit, self.high, self.cfg), ["local:tela"])
            with self.assertRaisesRegex(ValueError, "TELA_BIN"):
                route(explicit, self.high, dict(self.cfg, TELA_BIN=""))
            with self.assertRaisesRegex(ValueError, "TELA_MODELS"):
                route(explicit, self.high, dict(self.cfg, TELA_MODELS=""))

    def test_local_priority_and_cloud_failover(self) -> None:
        route = compute_targets.resolve_target_chain
        cfg = dict(self.cfg, REMOTE_COMFY_PRIMARY_URL="https://example.invalid")
        self.assertEqual(route({}, self.low, cfg), ["local:tela", "cloud:auto"])
        self.assertEqual(route({}, self.high, cfg), ["cloud:auto"])
        for changes in ({"TELA_BIN": ""}, {"TELA_MODELS": ""}, {"FEATURE_LOCAL_GPU": False}):
            self.assertEqual(route({}, self.low, {**cfg, **changes}), ["cloud:auto"])
        with patch.object(hw, "get_local_hardware", side_effect=AssertionError):
            self.assertEqual(route({"target": "cloud:auto"}, self.low, cfg), ["cloud:auto"])
        cfg.update(AUTODL_TOKEN="test", AUTODL_EXTRA_INSTANCES_JSON=[dict(slot="quality", uuid="q", manualOnly=True)])
        # Even a stale default chain or missing manualOnly flag must not wake quality.
        cfg["AUTODL_EXTRA_INSTANCES_JSON"][0]["manualOnly"] = False
        self.assertNotIn("quality", compute_targets.cloud_slots(cfg, include_manual=False))
        self.assertEqual(route({}, self.high, cfg), ["cloud:auto"])
        self.assertEqual(route({"target": "cloud:quality"}, self.high, cfg), ["cloud:quality"])
        quality = dict(self.high, target_chain=["cloud:quality", "cloud:auto"])
        self.assertEqual(route({}, quality, cfg), ["cloud:auto"])
        self.hardware.return_value = report()
        self.assertEqual(route({}, self.high, cfg), ["local:tela", "cloud:auto"])
        self.assertEqual(route({}, quality, cfg), ["local:tela", "cloud:auto"])

    def test_api_health_targets_and_profile_availability(self) -> None:
        _, api = self._start_test_server()

        def get(path):
            code, _, data = self._http(api, "GET", "/api/" + path)
            self.assertEqual(code, 200, data)
            return data

        for path in ("targets?probe=1", "health"):
            data = get(path)
            self.assertEqual(data["features"], dict(localGpu=True, cloudConfigured=False))
            self.assertEqual(data["localHardware"]["maxResolution"], "480p")
            self.assertTrue(data["localHardware"]["probed"])
            self.assertIn("480p", data["localHardware"]["summary"])
            self.assertTrue(data["localTela"]["modelsReady"])
            self.assertEqual(data["localTela"]["binaryPath"], sys.executable)
            self.assertEqual(data["localTela"]["presentModels"], list(hw.REQUIRED_MODELS))
            lane = next(row for row in data["targets"] if row["id"] == "local:tela")
            self.assertTrue(lane["available"] and lane["supported"] and lane["binaryReady"])
            self.assertEqual((lane["offloadLevel"], lane["disabledReason"], lane["missingModels"]), ("moderate", "", []))

        for path in ("profiles", "workflows"):
            rows = {r["id"]: r for r in get(path)[path]}
            self.assertTrue(all({"localReady", "localSupported", "localOffloadLevel", "localReason",
                                 "localModelsMissing", "cloudReady", "runnable"} <= row.keys() for row in rows.values()))
            if path == "profiles":
                self.assertEqual(len(rows), 8)
            low, high = rows[self.low["id"]], rows[self.high["id"]]
            self.assertTrue(low["localSupported"] and low["localReady"] and low["runnable"])
            self.assertEqual(low["localOffloadLevel"], "moderate")
            self.assertFalse(high["localSupported"] or high["localReady"] or high["cloudReady"] or high["runnable"])
            self.assertIn("480p", high["localReason"])
            if path == "profiles":
                self.assertNotIn("cloud_u32_480p", rows)
            else:
                self.assertFalse(rows["cloud_u32_480p"]["enabled"])
        detail = get("workflows/" + self.low["id"])
        self.assertTrue(detail["workflow"]["localReady"])
        self.assertNotIn("localReady", detail["manifest"])
        self.assertNotIn("localReady", detail["workflow"]["schema"])

        missing = hw.BASE_MODELS[0]
        (self.models / Path(missing).name).unlink()
        listing = get("targets?probe=1")
        lane = next(row for row in listing["targets"] if row["id"] == "local:tela")
        self.assertFalse(lane["available"] or lane["modelsReady"])
        self.assertEqual(lane["missingModels"], [missing])
        self.assertIn(missing, lane["disabledReason"])
        self.cfg.update(REMOTE_COMFY_PRIMARY_URL="https://example.invalid")
        low = next(row for row in get("profiles")["profiles"] if row["id"] == self.low["id"])
        self.assertEqual(low["localModelsMissing"], [missing])
        self.assertTrue(low["localSupported"] and low["cloudReady"] and low["runnable"])
        self.assertFalse(low["localReady"])

    def test_uninstalled_tela_and_weak_gpu_stay_visible(self) -> None:
        self.cfg.update(TELA_BIN="", LOCAL_TELA_URL="", LOCAL_TELA_ENABLED=False)
        for hardware in (report(), report(8192), report(ram=16), report(gpuVendor="amd"),
                         report(platform="darwin", gpuVendor="apple")):
            self.hardware.return_value = hardware
            status = compute_targets.list_compute_targets(self.cfg)
            row = next(r for r in status["targets"] if r["id"] == "local:tela")
            self.assertFalse(row["binaryReady"] or row["available"])
            self.assertEqual(row["supported"], hardware["localRunnable"])
            self.assertIn("TELA_BIN" if row["supported"] else "sm_86", row["disabledReason"])

    def test_comfy_readiness_is_scoped_to_the_media_endpoint(self) -> None:
        self.hardware.return_value = report()

        def probe(url, route, cfg, timeout):
            self.assertEqual(cfg, {})
            return (200, {}) if url.endswith(":8189") and route == "/system_stats" else (503, None)

        with patch.object(compute_targets, "_comfy_get_json", side_effect=probe), patch.object(
                compute_targets, "probe_comfy_queue_busy", return_value=False):
            rows = server._annotated_profiles(compiler.list_profiles(include_disabled=True), self.cfg)
        by_id = {row["id"]: row for row in rows}
        self.assertTrue(by_id["h3_image_edit"]["runnable"])
        self.assertFalse(by_id["cloud_u32_480p"]["runnable"])
        self.assertIn("8188", by_id["relayvsr_2k"]["localReason"])
        self.assertTrue(by_id[self.low["id"]]["localReady"])
