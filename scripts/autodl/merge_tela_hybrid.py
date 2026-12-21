"""Build Tela Hybrid checkpoints offline from adjacent FL2VA and Ref2VA files."""
import argparse
from functools import lru_cache
import json
import os
from pathlib import Path
import shutil
import struct
import tempfile

MODELS = {
    "int4": ("minimax-h3-fl2va-int4.safetensors", "minimax-h3-ref2va-int4.safetensors",
             "minimax-h3-hybrid-fl2va-ref2va-b25-49-int4-local.safetensors"),
    "int8": ("minimax_h3_fl2va_pruned_int8_convrot.safetensors",
             "minimax_h3_ref2va_pruned_int8_convrot.safetensors",
             "minimax_h3_hybrid_fl2va_ref2va_b25-49-int8-local.safetensors"),
}


def index(stream):
    size, = struct.unpack("<Q", stream.read(8))
    header = json.loads(stream.read(size))
    return {key.removeprefix("model.diffusion_model."): item
            for key, item in header.items() if key != "__metadata__"}, size + 8


@lru_cache(maxsize=1)
def half_table():
    # All possible BF16 patterns fit in a small lookup table.
    def convert(bits):
        value, = struct.unpack("<f", struct.pack("<I", bits << 16))
        try:
            return struct.pack("<e", value)
        except OverflowError:
            return struct.pack("<H", (bits & 0x8000) | 0x7c00)
    return [convert(i) for i in range(65536)]


def half(data):
    try:
        import numpy as np
    except ImportError:
        table = half_table()
        return b"".join(table[i] for i, in struct.iter_unpack("<H", data))
    return (np.frombuffer(data, "<u2").astype("<u4") << 16).view("<f4").astype("<f2").tobytes()


def merge(base, reference, target):
    if target.exists():
        print("skip", target)
        return
    with base.open("rb") as src, reference.open("rb") as ref:
        dest, start = index(src)
        donor, offset = index(ref)
        # Keep the FL2VA header, layout, and all non-AdaLN tensors byte-for-byte.
        fd, name = tempfile.mkstemp(dir=target.parent, suffix=".part")
        try:
            with os.fdopen(fd, "wb") as out:
                src.seek(0)
                shutil.copyfileobj(src, out, 16 << 20)
                for block in range(25, 50):
                    for part in ("weight", "bias"):
                        key = f"blocks.{block}.adaln_proj.linear.{part}"
                        a, b = dest[key], donor[key]
                        lo, hi = a["data_offsets"]
                        left, right = b["data_offsets"]
                        if (a["shape"] != b["shape"] or hi - lo != right - left
                                or start + hi > base.stat().st_size):
                            raise ValueError(f"incompatible tensor: {key}")
                        out.seek(start + lo)
                        ref.seek(offset + left)
                        remaining = right - left
                        while remaining:
                            chunk = ref.read(min(remaining, 4 << 20))
                            if not chunk:
                                raise EOFError(key)
                            remaining -= len(chunk)
                            if b["dtype"] == "BF16" and a["dtype"] == "F16":
                                chunk = half(chunk)
                            elif a["dtype"] != b["dtype"]:
                                raise ValueError(f"incompatible dtype: {key}")
                            out.write(chunk)
            os.replace(name, target)
            print("created", target)
        finally:
            Path(name).unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="diffusion_models directory")
    parser.add_argument("--variant", choices=MODELS)
    parser.add_argument("--output-dir", type=Path, help="store on data volume and link into diffusion_models")
    args = parser.parse_args()
    selected = [(v, files) for v, files in MODELS.items() if not args.variant or args.variant == v]
    merged_any = False
    for variant, files in selected:
        base, reference, target = (args.directory / file for file in files)
        if not args.variant and not target.exists() and not (base.exists() and reference.exists()):
            print("skip missing sources", variant)
            continue
        merged_any = True
        if args.output_dir and not target.exists():
            args.output_dir.mkdir(parents=True, exist_ok=True)
            stored = args.output_dir.resolve() / target.name
            merge(base, reference, stored)
            if not target.exists():
                target.symlink_to(stored)
        else:
            merge(base, reference, target)
    if not args.variant and not merged_any:
        raise FileNotFoundError(f"No complete FL2VA+Ref2VA source pair found in {args.directory}")
