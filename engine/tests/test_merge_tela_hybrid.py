"""Offline Hybrid merge tests using tiny safetensors fixtures."""
import importlib.util
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch

script = Path(__file__).resolve().parents[2] / "scripts/autodl/merge_tela_hybrid.py"
spec = importlib.util.spec_from_file_location("merge_tela_hybrid", script)
hybrid = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hybrid)


def weights(path, donor=False, int4=False):
    header = {}
    data = bytearray()
    for block in range(24, 51):
        for part in ("weight", "bias"):
            key = f"blocks.{block}.adaln_proj.linear.{part}"
            bf16 = int4 and donor and part == "weight"
            if int4 and donor:
                key = "model.diffusion_model." + key
            start = len(data)
            data.extend(struct.pack("<H", 0x4000) if bf16 else struct.pack("<e", 2 if donor else 1))
            header[key] = dict(dtype="BF16" if bf16 else "F16", shape=[1], data_offsets=[start, start + 2])
    raw = json.dumps(header).encode()
    raw += b" " * (-len(raw) % 8)
    path.write_bytes(struct.pack("<Q", len(raw)) + raw + data)


class HybridMergeTests(unittest.TestCase):
    def test_both_formats_without_numpy(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(sys.modules, numpy=None):
            for variant, files in hybrid.MODELS.items():
                base, ref, target = (Path(tmp, file) for file in files)
                weights(base)
                weights(ref, donor=True, int4=variant == "int4")
                hybrid.merge(base, ref, target)
                with target.open("rb") as stream:
                    hybrid.index(stream)
                    self.assertEqual(struct.unpack("<54e", stream.read()), (1, 1) + (2,) * 50 + (1, 1))
                before = target.stat().st_mtime_ns
                ref.unlink()
                hybrid.merge(base, ref, target)
                self.assertEqual(before, target.stat().st_mtime_ns)

    def test_truncated_source_never_publishes(self):
        with tempfile.TemporaryDirectory() as tmp:
            base, ref, target = (Path(tmp, file) for file in hybrid.MODELS["int8"])
            weights(base)
            weights(ref, donor=True)
            ref.write_bytes(ref.read_bytes()[:-8])
            with self.assertRaises(EOFError):
                hybrid.merge(base, ref, target)
            self.assertFalse(target.exists())
            self.assertFalse(list(Path(tmp).glob("*.part")))

    def test_cli_skips_missing_int4_when_int8_sources_exist(self):
        import subprocess
        with tempfile.TemporaryDirectory() as tmp:
            base, ref, target = (Path(tmp, file) for file in hybrid.MODELS["int8"])
            weights(base)
            weights(ref, donor=True)
            proc = subprocess.run([sys.executable, str(script), tmp], capture_output=True, text=True, check=True)
            self.assertIn("skip missing sources int4", proc.stdout)
            self.assertTrue(target.exists())
