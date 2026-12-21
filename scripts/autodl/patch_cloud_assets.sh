#!/usr/bin/env bash
# Lightweight incremental asset/node patcher for running AutoDL ComfyUI containers (zero secrets).
set -euo pipefail
export PYTHONUTF8=1 PYTHONUNBUFFERED=1
gateway_headers=()
gateway_token=${GATEWAY_TOKEN:-${REMOTE_COMFY_TOKEN:-}}
if [[ -n $gateway_token ]]; then
  gateway_headers=(-H "${REMOTE_COMFY_AUTH_HEADER:-Authorization}: $gateway_token")
fi

preset=""
restart=0
force_restart=0
verify_u32=0
verify_tela=0
tela_spec= gateway_spec= changed_runtime=0
add_models=()
add_git_nodes=()
add_tar_nodes=()

die() { echo "[patch-cloud] ERROR: $*" >&2; exit 1; }

while (($#)); do
  case "$1" in
    --preset)
      [[ -n ${2:-} ]] || die "--preset requires a value (e.g. u32)"
      preset=$2
      shift 2
      ;;
    --add-model)
      [[ -n ${2:-} ]] || die "--add-model requires SPEC"
      add_models+=("$2")
      shift 2
      ;;
    --add-node-git)
      [[ -n ${2:-} ]] || die "--add-node-git requires GIT_URL"
      add_git_nodes+=("$2")
      shift 2
      ;;
    --add-node-tar)
      [[ -n ${2:-} ]] || die "--add-node-tar requires TAR_PATH"
      add_tar_nodes+=("$2")
      shift 2
      ;;
    --install-tela) tela_spec=${2:?expected Tela binary, archive or HTTPS URL}; shift 2 ;;
    --sync-gateway) gateway_spec=${2:?expected gateway path or HTTPS URL}; shift 2 ;;
    --verify-tela) verify_tela=1; shift ;;
    --restart)
      restart=1
      shift
      ;;
    --force-restart)
      restart=1
      force_restart=1
      shift
      ;;
    --verify-u32)
      verify_u32=1
      shift
      ;;
    -h|--help)
      cat <<'EOF'
Usage: patch_cloud_assets.sh [options]
  --preset tela-w4a8         Install Hybrid checkpoints (INT4+INT8), Pika LoRA and FP16 video VAE
  --preset tela-int8         Install Hybrid INT8 checkpoint (FL2VA+Ref2VA b25-49), Pika LoRA and FP16 video VAE
  --install-tela SPEC        Install a local/HTTPS binary or tar.gz
  --sync-gateway SPEC        Atomically update gateway from local path or HTTPS
  --verify-tela              Verify binary and profile assets via gateway
  --preset u32               Ensure official Ref2VA + U32 Turbo v4 + 3D upscaler + shared U32 weights
  --add-model SPEC           "rel_path|expected_bytes|autodl_pool_path|hf_repo|hf_file" (repeatable)
  --add-node-git URL         Clone or fast-forward pull one custom node into ComfyUI/custom_nodes/
  --add-node-tar PATH        Extract one custom node .tar.gz into ComfyUI/custom_nodes/
  --restart                  Restart ComfyUI only if files changed (Wait for 6006 /object_info)
  --force-restart            Unconditionally restart ComfyUI
  --verify-u32               Verify all U32 + AddGuide + RelayVSR nodes and weights via live 127.0.0.1:6006/object_info
EOF
      exit 0
      ;;
    *)
      die "Unknown argument: $1"
      ;;
  esac
done

detect_active_comfy() {
  local pid cmd cwd
  if [[ -s /root/.autodl-comfy/comfy_dir ]]; then
    cwd=$(< /root/.autodl-comfy/comfy_dir)
    if [[ -f $cwd/main.py ]]; then
      echo "$cwd"
      return 0
    fi
  fi
  for pid in $(pgrep -f 'main\.py' 2>/dev/null || true); do
    cwd=$(readlink -f "/proc/$pid/cwd" 2>/dev/null || true)
    if [[ -n $cwd && -f $cwd/main.py ]]; then
      echo "$cwd"
      return 0
    fi
  done
  if [[ -f /root/ComfyUI/main.py ]]; then
    echo /root/ComfyUI
    return 0
  fi
  for cand in /root/ComfyUI-h3 /root/ComfyUI-master /root/autodl-tmp/ComfyUI /opt/ComfyUI; do
    if [[ -f $cand/main.py ]]; then
      echo "$cand"
      return 0
    fi
  done
  die "Cannot locate ComfyUI installation on instance"
}

detect_cuda_python() {
  local comfy="$1" pid exe cand
  for pid in $(pgrep -f 'main\.py' 2>/dev/null || true); do
    exe=$(readlink -f "/proc/$pid/exe" 2>/dev/null || true)
    if [[ -n $exe && -x $exe ]] && "$exe" -c "import torch; assert torch.cuda.is_available()" >/dev/null 2>&1; then
      echo "$exe"
      return 0
    fi
  done
  for cand in \
    "$comfy/.venv/bin/python" \
    "$comfy/venv/bin/python" \
    /root/ComfyUI/.venv/bin/python \
    /root/ComfyUI/venv/bin/python \
    /root/venv/bin/python \
    /root/.venv/bin/python \
    /root/miniconda3/bin/python \
    /opt/conda/bin/python; do
    if [[ -n $cand && -x $cand ]] && "$cand" -c "import torch; assert torch.cuda.is_available()" >/dev/null 2>&1; then
      echo "$cand"
      return 0
    fi
  done
  command -v python3 2>/dev/null || command -v python
}

ACTIVE_COMFY=$(detect_active_comfy)
PY_BIN=$(detect_cuda_python "$ACTIVE_COMFY")
echo "[patch-cloud] active_comfy=$ACTIVE_COMFY python=$PY_BIN"

MODELS_JSON=$("$PY_BIN" - "$ACTIVE_COMFY" "$preset" "${add_models[@]+"${add_models[@]}"}" <<'PATCH_PY'
import json
import os
import re
import shutil
import struct
import sys
import urllib.parse
import urllib.request
from pathlib import Path

active_comfy = Path(sys.argv[1])
preset = sys.argv[2]
extra_specs = sys.argv[3:]

PRESET_U32 = [
    (
        "diffusion_models/Cobijada_H3_Hybrid_Uncensored_pruned_hybrid_int8_convrot_pruned.safetensors",
        20970382008,
        "/.autodl/86/77/8a/86778a03dfccf4f3d150e6ec99ae7050",
        "Winnougan/Cobijada_Minimax-H3_Hybrid_Pruned_ComfyUI",
        "Cobijada_H3_Hybrid_Uncensored_pruned_hybrid_int8_convrot_pruned.safetensors",
    ),
    (
        "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors",
        20970379616,
        "/.autodl/Comfy-Org/MiniMax-H3/diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors",
        "Comfy-Org/MiniMax-H3",
        "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors",
    ),
    (
        "text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
        27141342152,
        "/.autodl/Comfy-Org/MiniMax-H3/text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
        "Comfy-Org/MiniMax-H3",
        "text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
    ),
    (
        "vae/minimax_h3_video_vae_fp16.safetensors",
        5207808496,
        "/.autodl/Comfy-Org/MiniMax-H3/vae/minimax_h3_video_vae_fp16.safetensors",
        "Comfy-Org/MiniMax-H3",
        "vae/minimax_h3_video_vae_fp16.safetensors",
    ),
    (
        "vae/minimax_h3_audio_vae_fp32.safetensors",
        605254808,
        "/.autodl/Comfy-Org/MiniMax-H3/vae/minimax_h3_audio_vae_fp32.safetensors",
        "Comfy-Org/MiniMax-H3",
        "vae/minimax_h3_audio_vae_fp32.safetensors",
    ),
    (
        "loras/minimax_h3_turbo_v4_step600_ema.safetensors",
        779849816,
        "/.autodl/8b/b5/39/8bb5391bc99b98427e09d6d3f9868220",
        "@PRIVATE_ASSETS_HF_REPO@",
        "loras/minimax_h3_turbo_v4_step600_ema.safetensors",
    ),
    (
        "loras/Motion_Repair_V2.safetensors",
        155110272,
        "/.autodl/b3/b8/30/b3b830291f5df8182827ac7b318c3002",
        "JOKER141/MiniMax-H3-General-Motion-Continuity-Repair",
        "Motion_Repair_V2.safetensors",
    ),
    (
        "latent_upscale_models/minimax_h3_latent_upscaler_3d_bf16.safetensors",
        690592992,
        "/.autodl/28/8b/fd/288bfdd07be4e76e06ac05cbac664cdb",
        "@PRIVATE_ASSETS_HF_REPO@",
        "latent_upscale_models/minimax_h3_latent_upscaler_3d_bf16.safetensors",
    ),
]

items: list[tuple[str, int, str, str, str]] = []
if preset == "u32":
    items.extend(PRESET_U32)
elif preset in ("tela-w4a8", "tela-int8"):
    items.extend([
        *[("diffusion_models/" + name, 20970379616, "/.autodl/Comfy-Org/MiniMax-H3/diffusion_models/" + name,
           "Comfy-Org/MiniMax-H3", "diffusion_models/" + name)
          for name in ("minimax_h3_fl2va_pruned_int8_convrot.safetensors", "minimax_h3_ref2va_pruned_int8_convrot.safetensors")],
        ("loras/pika_h3_flex_ref2va_v1_bf16.safetensors", 1956172304, "/.autodl/18/b6/39/18b639dd4eefb21d416317698978f296", "@PRIVATE_ASSETS_HF_REPO@", "loras/pika_h3_flex_ref2va_v1_bf16.safetensors"),
        ("vae/minimax_h3_video_vae_fp16.safetensors", 5207808496, "/.autodl/Comfy-Org/MiniMax-H3/vae/minimax_h3_video_vae_fp16.safetensors", "Comfy-Org/MiniMax-H3", "vae/minimax_h3_video_vae_fp16.safetensors"),
    ])
    if preset == "tela-w4a8":
        items.extend([
            ("diffusion_models/minimax-h3-ref2va-int4.safetensors", 11773628456, "-", "sfumato-ai/MiniMax-H3-INT4", "dit/minimax-h3-ref2va-int4.safetensors"),
            ("diffusion_models/minimax-h3-fl2va-int4.safetensors", 11776375210, "-", "sfumato-ai/MiniMax-H3-INT4", "dit/minimax-h3-fl2va-int4.safetensors"),
        ])
elif preset:
    raise SystemExit(f"Unsupported preset: {preset}")

for raw in extra_specs:
    parts = (raw.split("|") + ["0", "-", "-", "-"])[:5]
    rel, sz, pool, repo, hfile = parts
    items.append((rel.strip(), int(sz or 0), pool.strip() or "-", repo.strip() or "-", hfile.strip() or "-"))

def valid_safetensors(path: Path, expected_size: int) -> bool:
    if not path.is_file() or (expected_size and path.stat().st_size != expected_size):
        return False
    if path.suffix.lower() != ".safetensors":
        return path.stat().st_size > 0
    try:
        with path.open("rb") as stream:
            raw_len = stream.read(8)
            if len(raw_len) < 8:
                return False
            length, = struct.unpack("<Q", raw_len)
            if not 2 <= length <= 100_000_000:
                return False
            header = json.loads(stream.read(length))
            end = max(v["data_offsets"][1] for k, v in header.items() if k != "__metadata__")
            return end + length + 8 == path.stat().st_size
    except Exception:
        return False

def discover_writable_model_roots() -> list[Path]:
    cands: list[Path] = [
        active_comfy / "models",
        Path("/root/ComfyUI/models"),
        Path("/root/ComfyUI-h3/models"),
        Path("/root/autodl-tmp/comfy-data/models"),
    ]
    yaml_path = Path("/root/autodl-tmp/comfy-data/user/xiaolxl-managed-model-paths.yaml")
    if yaml_path.is_file():
        for line in yaml_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            m = re.match(r"^\s*base_path\s*:\s*(.+?)\s*$", line)
            if m:
                bp = Path(m.group(1).strip().strip("\"'"))
                if not str(bp).startswith("/.autodl"):
                    cands.append(bp)
    roots: list[Path] = []
    seen: set[Path] = set()
    for c in cands:
        if not c.is_dir():
            continue
        if str(c).startswith("/.autodl"):
            continue
        rc = c.resolve()
        if rc not in seen:
            seen.add(rc)
            roots.append(c)
    return roots

def link_into(link: Path, source: Path) -> bool:
    link.parent.mkdir(parents=True, exist_ok=True)
    if link.is_symlink() and link.readlink() == source:
        return False
    if link.is_file() and not link.is_symlink() and link.resolve() == source.resolve():
        return False
    if link.is_symlink() or link.is_file():
        link.unlink()
    link.symlink_to(source)
    return True

def download_resumable(urls: list[str], dest: Path, expected_size: int, headers: dict[str, str]) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    need = expected_size if expected_size else 1024**3
    margin = 3 * 1024**3
    free = shutil.disk_usage(dest.parent).free
    already = part.stat().st_size if part.is_file() else 0
    if free + already < need + margin:
        raise ValueError(f"磁盘空间不足（可用 {free / 1024**3:.1f} GiB，需 {(need + margin) / 1024**3:.1f} GiB）")
    last_err = None
    for url in urls:
        try:
            offset = part.stat().st_size if part.is_file() else 0
            req_headers = dict(headers)
            if offset > 0:
                req_headers["Range"] = f"bytes={offset}-"
            req = urllib.request.Request(url, headers=req_headers)
            with urllib.request.urlopen(req, timeout=180) as response:
                status = getattr(response, "status", 200)
                if offset > 0 and status != 206:
                    offset = 0
                mode_open = "ab" if (offset > 0 and status == 206) else "wb"
                with part.open(mode_open) as out:
                    while True:
                        chunk = response.read(8 * 1024 * 1024)
                        if not chunk:
                            break
                        out.write(chunk)
                    out.flush()
            if expected_size and not valid_safetensors(part, expected_size):
                raise ValueError("下载校验失败")
            os.replace(part, dest)
            return
        except Exception as exc:
            last_err = exc
    raise ValueError(f"下载失败: {type(last_err).__name__}: {last_err}")

roots = discover_writable_model_roots()
data_dir = Path(os.getenv("AUTODL_DATA_DIR", "/root/autodl-tmp"))
data_models = data_dir / "models"
changed = 0

for rel, size, pool, hf_repo, hf_file in items:
    source: Path | None = None
    how = ""

    # 1. Existing across writable roots or data_models
    for root in [*roots, data_models]:
        cand = root / rel
        if valid_safetensors(cand, size):
            source = cand.resolve() if cand.is_symlink() else cand
            how = f"existing:{root}"
            break

    # 2. Shared /.autodl pool (check direct path and /.autodl-model/data mirror if hash path)
    if source is None and pool != "-":
        pool_cands = [Path(pool)]
        if pool.startswith("/.autodl/") and not pool.startswith("/.autodl/Comfy-Org/"):
            pool_cands.append(Path("/.autodl-model/data/" + pool[len("/.autodl/"):]))
        for pc in pool_cands:
            if valid_safetensors(pc, size):
                source = pc
                how = "autodl_pool(0B)"
                break

    # 3. Resumable HF/URL download into data_models
    if source is None:
        if data_dir.exists() and os.stat(data_dir).st_dev == os.stat("/root").st_dev and os.getenv("ALLOW_SHARED_DISK") != "1":
            raise SystemExit(f"未命中 /.autodl 且 /root/autodl-tmp 与系统盘同分区，拒绝写入大模型 {rel}（如确认小权重可控请设 ALLOW_SHARED_DISK=1）")
        urls: list[str] = []
        headers = {"User-Agent": "aigc-director-studio-patch/1.0"}
        base = os.getenv("EXTRA_MODELS_BASE_URL", "").strip().rstrip("/")
        if base.startswith("https://"):
            urls.append(f"{base}/{rel}")
        resolved_repo = os.getenv("PRIVATE_ASSETS_HF_REPO", "").strip() if hf_repo == "@PRIVATE_ASSETS_HF_REPO@" else hf_repo
        if resolved_repo and resolved_repo != "-" and hf_file != "-":
            quoted = urllib.parse.quote(hf_file, safe="/")
            for ep in dict.fromkeys(e for e in (os.getenv("HF_ENDPOINT", "https://hf-mirror.com").strip().rstrip("/"), "https://huggingface.co") if e.startswith("http")):
                urls.append(f"{ep}/{resolved_repo}/resolve/main/{quoted}")
            tok = os.getenv("HF_TOKEN", "").strip()
            if tok:
                headers["Authorization"] = f"Bearer {tok}"
        if not urls:
            raise SystemExit(f"缺失权重 {rel}：未命中 /.autodl 共享池且未配置可用下载源")
        dest = data_models / rel
        download_resumable(urls, dest, size, headers)
        source = dest
        how = "downloaded"

    linked_now = 0
    for root in roots:
        if link_into(root / rel, source):
            linked_now += 1
    if linked_now > 0 or how == "downloaded":
        changed += 1
    print(f"[patch-cloud] MODEL_OK {rel} ({how}, linked_roots={len(roots)}, new_links={linked_now})", file=sys.stderr)

print(json.dumps({"changed": changed, "roots": [str(r) for r in roots]}))
PATCH_PY
)

changed_models=$("$PY_BIN" -c 'import json,sys; print(json.loads(sys.argv[1])["changed"])' "$MODELS_JSON")
changed_nodes=0

for url in "${add_git_nodes[@]+"${add_git_nodes[@]}"}"; do
  dir_name=$(basename "${url%.git}")
  dest="$ACTIVE_COMFY/custom_nodes/$dir_name"
  if [[ -d $dest/.git ]]; then
    echo "[patch-cloud] Updating git node $dir_name..."
    git -C "$dest" pull --ff-only
    changed_nodes=$((changed_nodes + 1))
  elif [[ ! -d $dest ]]; then
    echo "[patch-cloud] Cloning git node $dir_name..."
    [[ -f /etc/network_turbo ]] && source /etc/network_turbo >/dev/null 2>&1 || true
    git clone --depth 1 "$url" "$dest"
    if [[ -f $dest/requirements.txt ]]; then
      "$PY_BIN" -c 'import torch,importlib.metadata as m; print("\n".join(n+"=="+m.version(n) for n in ("torch","torchvision","torchaudio") if n in m.packages_distributions()))' > /tmp/patch_torch_constraints.txt
      "$PY_BIN" -m pip install --no-cache-dir -c /tmp/patch_torch_constraints.txt -r "$dest/requirements.txt"
      rm -f /tmp/patch_torch_constraints.txt
    fi
    changed_nodes=$((changed_nodes + 1))
  else
    echo "[patch-cloud] Custom node already exists (non-git): $dir_name"
  fi
done

for tar_path in "${add_tar_nodes[@]+"${add_tar_nodes[@]}"}"; do
  [[ -f $tar_path ]] || die "Tarball not found: $tar_path"
  "$PY_BIN" - "$tar_path" "$ACTIVE_COMFY/custom_nodes" <<'TAR_PY'
import sys, tarfile
from pathlib import Path

tar_path = Path(sys.argv[1])
dest_dir = Path(sys.argv[2])
dest_dir.mkdir(parents=True, exist_ok=True)
with tarfile.open(tar_path, "r:*") as tf:
    for m in tf.getmembers():
        p = Path(m.name)
        if p.is_absolute() or ".." in p.parts:
            raise SystemExit(f"Unsafe tar entry: {m.name}")
    tf.extractall(dest_dir)
print("[patch-cloud] Extracted", tar_path.name)
TAR_PY
  changed_nodes=$((changed_nodes + 1))
done

if [[ $preset == tela-w4a8 || $preset == tela-int8 || -n $tela_spec || -n $gateway_spec ]]; then
  merge_src="$(dirname "$0")/merge_tela_hybrid.py"
  state=/root/.autodl-comfy
  mkdir -p "$state"
  if [[ -f $merge_src && ! $merge_src -ef $state/merge_tela_hybrid.py ]]; then
    install -m 755 "$merge_src" "$state/merge_tela_hybrid.py"
  fi
  if [[ -f $state/merge_tela_hybrid.py ]]; then
    if [[ $preset == tela-int8 ]]; then
      "$PY_BIN" "$state/merge_tela_hybrid.py" "$ACTIVE_COMFY/models/diffusion_models" --variant int8 --output-dir "${AUTODL_DATA_DIR:-/root/autodl-tmp}/models/diffusion_models"
    else
      "$PY_BIN" "$state/merge_tela_hybrid.py" "$ACTIVE_COMFY/models/diffusion_models" --output-dir "${AUTODL_DATA_DIR:-/root/autodl-tmp}/models/diffusion_models"
    fi
  fi
  mkdir -p /root/.tela
  ln -sfnT "$ACTIVE_COMFY/models" /root/.tela/models
fi
fetch_spec() {
  case "$1" in
    https://*) curl -fsSL --proto '=https' --proto-redir '=https' "$1" -o "$2" ;;
    *) cp -- "$1" "$2" ;;
  esac
}
if [[ -n $tela_spec || -n $gateway_spec ]]; then
  state=/root/.autodl-comfy
  mkdir -p "$state"
  staging=$(mktemp -d "$state/.patch.XXXXXX")
  trap 'rm -rf -- "$staging"' EXIT
  if [[ -n $tela_spec ]]; then
    fetch_spec "$tela_spec" "$staging/input"
    if tar -tzf "$staging/input" >"$staging/list" 2>/dev/null; then
      if grep -qE '(^/|(^|/)\.\.(/|$))' "$staging/list"; then
        die 'Unsafe path in tela archive'
      fi
      member=$(awk -F/ '$NF == "tela" { print }' "$staging/list")
      [[ -n $member && $member != *$'\n'* ]] || die 'Expected one tela executable in archive'
      if grep -q '^bin/tela$' "$staging/list"; then
        tar -xzf "$staging/input" -C /usr/local
        ldconfig /usr/local/lib 2>/dev/null || true
        /usr/local/bin/tela doctor
        changed_runtime=1
      else
        tar -xzOf "$staging/input" -- "$member" >"$staging/tela"
        chmod 755 "$staging/tela"
        "$staging/tela" doctor
        if ! cmp -s "$staging/tela" /usr/local/bin/tela; then
          install -m 755 "$staging/tela" /usr/local/bin/tela.new
          mv -f /usr/local/bin/tela.new /usr/local/bin/tela
          changed_runtime=1
        fi
      fi
    else
      mv "$staging/input" "$staging/tela"
      chmod 755 "$staging/tela"
      "$staging/tela" doctor
      if ! cmp -s "$staging/tela" /usr/local/bin/tela; then
        install -m 755 "$staging/tela" /usr/local/bin/tela.new
        mv -f /usr/local/bin/tela.new /usr/local/bin/tela
        changed_runtime=1
      fi
    fi
  fi
  if [[ -n $gateway_spec ]]; then
    fetch_spec "$gateway_spec" "$staging/gateway.py"
    "$PY_BIN" -m py_compile "$staging/gateway.py"
    if ! cmp -s "$staging/gateway.py" "$state/cloud_gateway_6006.py"; then
      chmod 755 "$staging/gateway.py"
      mv -f "$staging/gateway.py" "$state/cloud_gateway_6006.py"
      changed_runtime=1
    fi
    if [[ ! -f $state/bake.sh ]] || ! grep -q 'cloud_gateway_6006.py' "$state/bake.sh"; then
      launcher="$(dirname "$0")/bake_autodl_base_image.sh"
      [[ -f $launcher ]] || die 'Legacy image requires sibling bake_autodl_base_image.sh next to patch_cloud_assets.sh'
      install -m 755 "$launcher" "$staging/bake.sh"
      mv -f "$staging/bake.sh" "$state/bake.sh"
      echo "$ACTIVE_COMFY" > "$state/comfy_dir"
      echo "$PY_BIN" > "$state/python"
      if [[ ! -x /root/start_comfyui_6006.sh ]]; then
        cat > /root/start_comfyui_6006.sh <<'START'
#!/usr/bin/env bash
exec /root/.autodl-comfy/bake.sh --start "$@"
START
        chmod 755 /root/start_comfyui_6006.sh
      fi
      changed_runtime=1
    fi
  fi
fi
should_restart=0
if ((force_restart)); then
  should_restart=1
elif ((restart)) && ((changed_models > 0 || changed_nodes > 0 || changed_runtime)); then
  should_restart=1
fi

if ((should_restart)); then
  echo "[patch-cloud] Gracefully restarting ComfyUI (changed_models=$changed_models changed_nodes=$changed_nodes)..."
  if [[ -x /root/start_comfyui_6006.sh && -s /root/.autodl-comfy/comfy_dir ]]; then
    echo "[patch-cloud] Switching/launching canonical ComfyUI via /root/start_comfyui_6006.sh..."
    for pat in 'runtime_boot\.sh' 'runtime_control\.py' 'python[^ ]* .*cloud_gateway_6006\.py' 'main\.py.*(--port|listen)'; do
      for mpid in $(pgrep -f "$pat" 2>/dev/null || true); do
        [[ $mpid == "$$" || $mpid == "$PPID" ]] && continue
        kill -TERM "$mpid" 2>/dev/null || true
      done
    done
    for _ in {1..15}; do
      if ! pgrep -f 'runtime_control\.py|python[^ ]* .*cloud_gateway_6006\.py|main\.py.*(--port|listen)' >/dev/null 2>&1; then
        break
      fi
      sleep 1
    done
    for mpid in $(pgrep -f 'runtime_control\.py|python[^ ]* .*cloud_gateway_6006\.py|main\.py.*(--port|listen)' 2>/dev/null || true); do
      [[ $mpid == "$$" || $mpid == "$PPID" ]] && continue
      kill -KILL "$mpid" 2>/dev/null || true
    done
    nohup /root/start_comfyui_6006.sh >/root/autodl-tmp/comfy-6006.log 2>&1 </dev/null &
  else
    has_rt=0
    if pgrep -f 'runtime_control\.py' >/dev/null 2>&1; then
      has_rt=1
    fi
    old_pids=$(pgrep -f 'main\.py.*(--port|listen)' 2>/dev/null || true)
    for pid in $old_pids; do kill -TERM "$pid" 2>/dev/null || true; done
    for _ in {1..15}; do
      still=0
      for pid in $old_pids; do
        if kill -0 "$pid" 2>/dev/null; then still=1; fi
      done
      ((still == 0)) && break
      sleep 1
    done
    for pid in $old_pids; do kill -KILL "$pid" 2>/dev/null || true; done

    respawned=0
    if ((has_rt)); then
      echo "[patch-cloud] Waiting for supervisor runtime_control.py to respawn ComfyUI..."
      for _ in {1..20}; do
        if pgrep -f 'main\.py' >/dev/null 2>&1; then
          respawned=1
          break
        fi
        sleep 1
      done
    fi
    ((respawned == 1)) || die "Cannot respawn ComfyUI without /root/start_comfyui_6006.sh"
  fi

  ready=0
  for _ in {1..60}; do
    if curl -fsS "${gateway_headers[@]}" --max-time 3 http://127.0.0.1:6006/object_info >/dev/null 2>&1; then
      ready=1
      break
    fi
    sleep 2
  done
  ((ready == 1)) || die "ComfyUI did not recover on 127.0.0.1:6006 after restart"
  echo "[patch-cloud] ComfyUI restarted and 6006/object_info is READY"
fi

if ((verify_u32)); then
  "$PY_BIN" - <<'VERIFY_PY'
import json, os, urllib.request
token = os.getenv("GATEWAY_TOKEN") or os.getenv("REMOTE_COMFY_TOKEN")
headers = {os.getenv("REMOTE_COMFY_AUTH_HEADER", "Authorization"): token} if token else {}
req = urllib.request.Request("http://127.0.0.1:6006/object_info", headers=headers)
with urllib.request.urlopen(req, timeout=30) as r:
    info = json.load(r)

required_nodes = [
    "KiSelfLiftH3Sampler",
    "KiSelfLiftH3TST",
    "H3SigmaRefiner",
    "BlockSparseAttention",
    "ModelAttentionBackend",
    "ki_MiniMaxH3ReferenceToVideo",
    "MiniMaxH3AddGuide",
    "RelayVSRConditioning",
    "VSRDecode",
]
missing_nodes = [n for n in required_nodes if n not in info]

def choices(node: str, field: str) -> list[str]:
    sp = info.get(node) or {}
    inp = sp.get("input") or {}
    for sec in (inp.get("required") or {}, inp.get("optional") or {}):
        if field in sec:
            fs = sec[field]
            if isinstance(fs, list) and fs:
                if isinstance(fs[0], list):
                    return [str(x) for x in fs[0]]
                if fs[0] == "COMBO" and len(fs) > 1 and isinstance(fs[1], dict):
                    return [str(x) for x in (fs[1].get("options") or [])]
    return []

model_checks = [
    ("UNETLoader", "unet_name", "Cobijada_H3_Hybrid_Uncensored_pruned_hybrid_int8_convrot_pruned.safetensors"),
    ("UNETLoader", "unet_name", "minimax_h3_ref2va_pruned_int8_convrot.safetensors"),
    ("CLIPLoader", "clip_name", "qwen3vl_32b_minimax_h3_int8_convrot.safetensors"),
    ("VAELoader", "vae_name", "minimax_h3_video_vae_fp16.safetensors"),
    ("VAELoader", "vae_name", "minimax_h3_audio_vae_fp32.safetensors"),
    ("LoraLoaderModelOnly", "lora_name", "minimax_h3_turbo_v4_step600_ema.safetensors"),
    ("LoraLoaderModelOnly", "lora_name", "Motion_Repair_V2.safetensors"),
    ("KiSelfLiftH3Sampler", "upscaler_model", "minimax_h3_latent_upscaler_3d_bf16.safetensors"),
    ("UNETLoader", "unet_name", "relayvsr_x2_lightx2v_int8_convrot.safetensors"),
    ("VAELoader", "vae_name", "relayvsr_flash_vae_x2_fp32.safetensors"),
]
missing_models = []
for node, field, fname in model_checks:
    if fname not in choices(node, field):
        missing_models.append(f"{node}.{field}: {fname}")

print("[patch-cloud] VERIFY_U32 nodes_ok=", not missing_nodes, "missing_nodes=", missing_nodes)
print("[patch-cloud] VERIFY_U32 models_ok=", not missing_models, "missing_models=", missing_models)
if missing_nodes or missing_models:
    raise SystemExit(1)
VERIFY_PY
fi
if ((verify_tela)); then
  "$PY_BIN" - <<'PY'
import json, os, urllib.request
token = os.environ.get("GATEWAY_TOKEN") or os.environ.get("REMOTE_COMFY_TOKEN")
header = os.environ.get("REMOTE_COMFY_AUTH_HEADER", "Authorization")
req = urllib.request.Request("http://127.0.0.1:6006/tela/health", headers={header: token} if token else {})
with urllib.request.urlopen(req, timeout=30) as resp:
    health = json.load(resp)
required = """loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors
diffusion_models/minimax-h3-ref2va-int4.safetensors
diffusion_models/minimax-h3-fl2va-int4.safetensors
diffusion_models/minimax-h3-hybrid-fl2va-ref2va-b25-49-int4-local.safetensors
diffusion_models/minimax_h3_hybrid_fl2va_ref2va_b25-49-int8-local.safetensors
loras/pika_h3_flex_ref2va_v1_bf16.safetensors
vae/minimax_h3_video_vae_fp16.safetensors
text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors
vae/minimax_h3_audio_vae_fp32.safetensors""".splitlines()
missing = [p for p in required if p.split("/")[1] not in health["models"].get(p.split("/")[0], [])]
if missing or not health["tela_bin_ready"]:
    raise SystemExit(f"Tela verification failed: binary={health['tela_bin_ready']} missing={missing}")
print("Tela binary and profile weights ready")
PY
fi
