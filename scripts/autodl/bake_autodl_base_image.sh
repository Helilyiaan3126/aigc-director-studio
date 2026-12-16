#!/usr/bin/env bash
# AutoDL ordinary container or AutoDL.Art App Instance provisioning. Run as root.
set -euo pipefail
export PYTHONUTF8=1 PYTHONUNBUFFERED=1
gateway_headers=()
gateway_token=${GATEWAY_TOKEN:-${REMOTE_COMFY_TOKEN:-}}
if [[ -n $gateway_token ]]; then
  gateway_headers=(-H "${REMOTE_COMFY_AUTH_HEADER:-Authorization}: $gateway_token")
fi
comfy=${COMFY_DIR:-}
comfy_explicit=0
if [[ -n $comfy ]]; then comfy_explicit=1; fi
data=${AUTODL_DATA_DIR:-/root/autodl-tmp}
state=/root/.autodl-comfy
die() { echo "$*" >&2; exit 1; }
tela=0 krea=0 moss=0 private_nodes=0 verify=0 start=0 commit= tag=
while (($#)); do
  case "$1" in
    --with-tela) tela=1 ;;
    --with-krea2) krea=1 ;;
    --with-moss) moss=1 ;;
    --with-private-nodes) private_nodes=1 ;;
    --with-all) krea=1; moss=1; private_nodes=1 ;;
    --verify) verify=1 ;;
    --comfy-dir) [[ -n ${2:-} ]] || die '需要 ComfyUI 目录'; comfy=$2; comfy_explicit=1; shift ;;
    --comfy-tag) [[ -n ${2:-} ]] || die '需要 ComfyUI tag'; tag=$2; shift ;;
    --comfy-commit) [[ ${2:-} =~ ^[a-fA-F0-9]{7,40}$ ]] || die '需要 ComfyUI commit SHA'; commit=$2; shift ;;
    --start) start=1; shift; break ;;
    *) die "未知参数 $1" ;;
  esac
  shift
done

detect_comfy() {
  if ((comfy_explicit)); then return 0; fi
  if [[ -f $state/comfy_dir ]] && [[ -s $state/comfy_dir ]]; then
    comfy=$(<"$state/comfy_dir")
    return 0
  fi
  for cand in /root/ComfyUI-h3 /root/ComfyUI /root/ComfyUI-master /root/autodl-tmp/ComfyUI /opt/ComfyUI; do
    if [[ -f $cand/main.py ]]; then comfy=$cand; return 0; fi
  done
  comfy=/root/ComfyUI
}
detect_comfy

detect_python() {
  if [[ -f $state/python ]] && [[ -x $(<"$state/python") ]]; then
    py=$(<"$state/python")
    return 0
  fi
  for cand in \
    "$comfy/.venv/bin/python" \
    "$comfy/venv/bin/python" \
    /root/ComfyUI/.venv/bin/python \
    /root/ComfyUI/venv/bin/python \
    /root/venv/bin/python \
    /root/.venv/bin/python \
    /root/miniconda3/bin/python \
    /root/miniconda3/envs/*/bin/python \
    /opt/conda/bin/python \
    /opt/conda/envs/*/bin/python \
    "$(command -v python3 2>/dev/null || true)" \
    "$(command -v python 2>/dev/null || true)"; do
    if [[ -n $cand && -x $cand ]] && "$cand" -c "import torch; assert torch.cuda.is_available()" >/dev/null 2>&1; then
      py=$cand
      return 0
    fi
  done
  py=$(command -v python3 2>/dev/null || command -v python)
}
detect_python

# Save the chosen profile in the image. Verify/start honors saved optional groups.
if ((start || verify)) && [[ -f $state/groups ]]; then
  read -r saved_krea saved_moss saved_priv saved_tela < "$state/groups" || true
  ((tela |= ${saved_tela:-0}, krea |= ${saved_krea:-0}, moss |= ${saved_moss:-0}, private_nodes |= ${saved_priv:-0}, 1))
fi

manifest() {
  cat <<'MODELS'
tela diffusion_models/minimax-h3-ref2va-int4.safetensors 11773628456 - sfumato-ai/MiniMax-H3-INT4 dit/minimax-h3-ref2va-int4.safetensors
tela diffusion_models/minimax-h3-fl2va-int4.safetensors 11776375210 - sfumato-ai/MiniMax-H3-INT4 dit/minimax-h3-fl2va-int4.safetensors
tela loras/pika_h3_flex_ref2va_v1_bf16.safetensors 1956172304 /.autodl/18/b6/39/18b639dd4eefb21d416317698978f296 @PRIVATE_ASSETS_HF_REPO@ loras/pika_h3_flex_ref2va_v1_bf16.safetensors
base diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors 20970379616 /.autodl/Comfy-Org/MiniMax-H3/diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors Comfy-Org/MiniMax-H3 diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors
base diffusion_models/Cobijada_H3_Hybrid_Uncensored_pruned_hybrid_int8_convrot_pruned.safetensors 20970382008 /.autodl/86/77/8a/86778a03dfccf4f3d150e6ec99ae7050 Winnougan/Cobijada_Minimax-H3_Hybrid_Pruned_ComfyUI Cobijada_H3_Hybrid_Uncensored_pruned_hybrid_int8_convrot_pruned.safetensors
base diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors 20970379616 /.autodl/Comfy-Org/MiniMax-H3/diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors Comfy-Org/MiniMax-H3 diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors
base text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors 27141342152 /.autodl/Comfy-Org/MiniMax-H3/text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors Comfy-Org/MiniMax-H3 text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors
base vae/minimax_h3_video_vae_fp16.safetensors 5207808496 /.autodl/Comfy-Org/MiniMax-H3/vae/minimax_h3_video_vae_fp16.safetensors Comfy-Org/MiniMax-H3 vae/minimax_h3_video_vae_fp16.safetensors
base vae/minimax_h3_audio_vae_fp32.safetensors 605254808 /.autodl/Comfy-Org/MiniMax-H3/vae/minimax_h3_audio_vae_fp32.safetensors Comfy-Org/MiniMax-H3 vae/minimax_h3_audio_vae_fp32.safetensors
base loras/minimax_h3_turbo_v4_step600_ema.safetensors 779849816 /.autodl/8b/b5/39/8bb5391bc99b98427e09d6d3f9868220 @PRIVATE_ASSETS_HF_REPO@ loras/minimax_h3_turbo_v4_step600_ema.safetensors
base latent_upscale_models/minimax_h3_latent_upscaler_3d_bf16.safetensors 690592992 /.autodl/28/8b/fd/288bfdd07be4e76e06ac05cbac664cdb @PRIVATE_ASSETS_HF_REPO@ latent_upscale_models/minimax_h3_latent_upscaler_3d_bf16.safetensors
base loras/minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors 1956193000 /.autodl/77/0c/18/770c18b12a4560787c83d72aeea9b9d6 lightx2v/Minimax-h3-Turbo minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors
base loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors 1956193000 /.autodl/34/96/d1/3496d1ffa7bedbbb2513f541b94dfc27 lightx2v/Minimax-h3-Turbo minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors
base loras/Motion_Repair_V2.safetensors 155110272 /.autodl/b3/b8/30/b3b830291f5df8182827ac7b318c3002 JOKER141/MiniMax-H3-General-Motion-Continuity-Repair Motion_Repair_V2.safetensors
base loras/H3_speed_slider_1.1.safetensors 10093356 /.autodl/83/e2/3d/83e23d3816f6ac855a110dcf33b5102e @PRIVATE_ASSETS_HF_REPO@ loras/H3_speed_slider_1.1.safetensors
base diffusion_models/relayvsr_x2_lightx2v_int8_convrot.safetensors 5163295248 /.autodl/27/36/e2/2736e205f4177a57c477fc28a6d281c7 Comfy-Org/RelayVSR diffusion_models/relayvsr_x2_lightx2v_int8_convrot.safetensors
base vae/relayvsr_flash_vae_x2_fp32.safetensors 127759464 /.autodl/60/91/d2/6091d2422003489f5ea71607abebcbf3 Comfy-Org/RelayVSR vae/relayvsr_flash_vae_x2_fp32.safetensors
base diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors 20979314802 /.autodl/e8/07/8a/e8078ad3bbe7c590efc2fef677f8ac7f Comfy-Org/MiniMax-H3-Image diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors
base vae/minimax_h3_image_vae_fp16.safetensors 1168505312 /.autodl/f3/0e/e3/f30ee3edb1b41c7799833bbd92556a62 Comfy-Org/MiniMax-H3-Image vae/minimax_h3_image_vae_fp16.safetensors
krea diffusion_models/krea2_turbo_int8_convrot.safetensors 13492686496 /.autodl/d8/1a/6f/d81a6f83e8acf36fe43fc7cd361a8ff2 Comfy-Org/Krea-2 diffusion_models/krea2_turbo_int8_convrot.safetensors
krea text_encoders/qwen3vl_4b_int8_convrot.safetensors 4858559240 /.autodl/2f/56/c9/2f56c9fcf611872953379be20ab11197 Comfy-Org/Krea-2 text_encoders/qwen3vl_4b_int8_convrot.safetensors
krea vae/qwen_image_vae.safetensors 253806246 /.autodl/circlestone-labs/Anima/split_files/vae/qwen_image_vae.safetensors Comfy-Org/Krea-2 vae/qwen_image_vae.safetensors
krea loras/krea2_style_reference.safetensors 457111760 /.autodl/13/62/0f/13620f1f1668828e2f933634293b488c Comfy-Org/Krea-2 loras/krea2_style_reference.safetensors
moss diffusion_models/moss_image_sft_int8_convrot.safetensors 0 - - -
moss text_encoders/qwen3.5_9b_int8_convrot.safetensors 0 - - -
moss vae/flux2-vae.safetensors 0 - - -
moss loras/moss_image_sft_4step_v2.0.safetensors 0 - - -
moss loras/moss_image_sft_banding_fix_L37-41_bf16.safetensors 0 - - -
MODELS
}

assets() {
  "$py" - "$1" "$krea" "$moss" "$private_nodes" "$comfy" "$data" "$tela" 3< <(manifest) <<'PY'
import json, os, shutil, struct, sys, urllib.error, urllib.parse, urllib.request
from pathlib import Path

mode, krea, moss, private_nodes, comfy_str, data_str, tela = sys.argv[1:]
comfy_dir = Path(comfy_str)
data_dir = Path(data_str)
root = data_dir / "models"
extra_models_dir = data_dir / "comfy-data" / "models"
groups = {"base"} | ({"krea"} if krea == "1" else set()) | ({"moss"} if moss == "1" else set())
if tela == "1":
    groups.add("tela")
loaders = {
    "diffusion_models": ("UNETLoader", "unet_name"),
    "vae": ("VAELoader", "vae_name"),
    "text_encoders": ("CLIPLoader", "clip_name"),
    "loras": ("LoraLoaderModelOnly", "lora_name"),
    "latent_upscale_models": ("KiSelfLiftH3Sampler", "upscaler_model"),
}
errors = []

if mode == "verify":
    token = os.getenv("GATEWAY_TOKEN") or os.getenv("REMOTE_COMFY_TOKEN")
    headers = {os.getenv("REMOTE_COMFY_AUTH_HEADER", "Authorization"): token} if token else {}
    with urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:6006/object_info", headers=headers), timeout=30) as response:
        info = json.load(response)
    if tela == "1":
        with urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:6006/tela/health", headers=headers), timeout=30) as response:
            health = json.load(response)
        if not health["tela_bin_ready"]:
            errors.append("tela binary")
    nodes = (
        "MiniMaxH3ReferenceToVideo MiniMaxH3ImageToVideo MiniMaxH3AddGuide MiniMaxH3SigmaShift "
        "MiniMaxH3ImageConditioning BlockSparseAttention ModelAttentionBackend "
        "RelayVSRConditioning VSRDecode LoadVideo "
        "GetVideoComponents VAEDecodeAudio CreateVideo SaveVideo SaveImage "
        "BasicGuider SamplerCustomAdvanced KSampler CLIPLoader VAELoader "
        "UNETLoader LoraLoaderModelOnly"
    )
    if "moss" in groups:
        nodes += " EmptyFlux2LatentImage"
    if private_nodes == "1":
        nodes += " KiSelfLiftH3Sampler KiSelfLiftH3TST H3SigmaRefiner ki_MiniMaxH3ReferenceToVideo"
    for node in nodes.split():
        print("节点", node, "OK" if node in info else "缺失")
        if node not in info:
            errors.append(node)

def valid(path: Path, size: int) -> bool:
    if not path.is_file() or (size and path.stat().st_size != size):
        return False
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
    except (ValueError, KeyError, TypeError, struct.error, OSError):
        return False

def link_into(link: Path, source: Path) -> None:
    link.parent.mkdir(parents=True, exist_ok=True)
    if link.is_symlink() and link.readlink() == source:
        return
    if link.is_file() and not link.is_symlink() and link.resolve() == source.resolve():
        return
    if link.is_symlink() or link.is_file():
        link.unlink()
    link.symlink_to(source)

def download_resumable(urls: list[str], dest: Path, expected_size: int, headers: dict[str, str]) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    need = expected_size if expected_size else 1024**3
    margin = 3 * 1024**3
    free = shutil.disk_usage(dest.parent).free
    already = part.stat().st_size if part.is_file() else 0
    if free + already < need + margin:
        raise ValueError(f"数据盘空间不足（可用 {free / 1024**3:.1f} GiB，需 {(need + margin) / 1024**3:.1f} GiB）")

    last_err = None
    for url in urls:
        try:
            offset = part.stat().st_size if part.is_file() else 0
            if expected_size and offset >= expected_size:
                if valid(part, expected_size):
                    os.replace(part, dest)
                    return
                part.unlink(missing_ok=True)
                offset = 0
            req_headers = dict(headers)
            if offset > 0:
                req_headers["Range"] = f"bytes={offset}-"
            req = urllib.request.Request(url, headers=req_headers)
            with urllib.request.urlopen(req, timeout=180) as response:
                status = getattr(response, "status", 200)
                if offset > 0 and status != 206:
                    offset = 0
                cl_raw = response.headers.get("Content-Length")
                total = (int(cl_raw) + offset) if cl_raw else expected_size
                if expected_size and total and total != expected_size:
                    raise ValueError(f"远程长度不符: got {total}, expected {expected_size}")
                mode_open = "ab" if (offset > 0 and status == 206) else "wb"
                with part.open(mode_open) as out:
                    while True:
                        chunk = response.read(8 * 1024 * 1024)
                        if not chunk:
                            break
                        out.write(chunk)
                    out.flush()
            if not valid(part, expected_size):
                raise ValueError("下载校验失败（体积或 safetensors 头不完整）")
            os.replace(part, dest)
            return
        except Exception as exc:
            last_err = exc
    raise ValueError(f"下载失败: {type(last_err).__name__}: {last_err}")

def restore(rel: str, size: int, shared: str, hf_repo: str, hf_file: str) -> str:
    dest = root / rel
    link = comfy_dir / "models" / rel
    comfy_data_link = extra_models_dir / rel if extra_models_dir.is_dir() else None
    source: Path | None = None
    how = ""

    # 1. Existing valid file/symlink in ComfyUI/models or extra_models_dir or data/models
    for cand, label in [
        (link, "existing"),
        (comfy_data_link, "existing_comfy_data") if comfy_data_link else (None, ""),
        (dest, "existing_data"),
    ]:
        if cand is not None and valid(cand, size):
            source = cand.resolve() if cand.is_symlink() else cand
            how = label
            break

    # 2. AutoDL /.autodl shared read-only pool (0 disk download)
    if source is None and shared != "-":
        pool_cands = [Path(shared)]
        if shared.startswith("/.autodl/") and not shared.startswith("/.autodl/Comfy-Org/"):
            pool_cands.append(Path("/.autodl-model/data/" + shared[len("/.autodl/"):]))
        for shared_path in pool_cands:
            if valid(shared_path, size):
                source = shared_path
                how = "autodl_pool"
                break

    # 3. EXTRA_MODELS_BASE_URL or HuggingFace fallback
    if source is None:
        if os.stat(data_dir).st_dev == os.stat("/root").st_dev and os.getenv("ALLOW_SHARED_DISK") != "1":
            raise ValueError("数据目录与系统盘共用设备且未命中 /.autodl 共享库，拒绝写入系统盘")
        urls: list[str] = []
        headers: dict[str, str] = {"User-Agent": "aigc-director-studio-autodl/1.0"}
        base = os.getenv("EXTRA_MODELS_BASE_URL", "").strip().rstrip("/")
        if base.startswith("https://"):
            urls.append(f"{base}/{rel}")
        resolved_repo = hf_repo
        if resolved_repo == "@PRIVATE_ASSETS_HF_REPO@":
            resolved_repo = os.getenv("PRIVATE_ASSETS_HF_REPO", "").strip()
        if resolved_repo and resolved_repo != "-" and hf_file != "-":
            quoted = urllib.parse.quote(hf_file, safe="/")
            endpoints = [
                os.getenv("HF_ENDPOINT", "https://hf-mirror.com").strip().rstrip("/"),
                "https://huggingface.co",
            ]
            for ep in dict.fromkeys(e for e in endpoints if e.startswith("http")):
                urls.append(f"{ep}/{resolved_repo}/resolve/main/{quoted}")
            hf_tok = os.getenv("HF_TOKEN", "").strip()
            if hf_tok:
                headers["Authorization"] = f"Bearer {hf_tok}"
        if not urls:
            raise ValueError("未命中共享盘，且未配置可用的下载来源 (EXTRA_MODELS_BASE_URL / HF)")
        download_resumable(urls, dest, size, headers)
        source = dest
        how = "downloaded"

    link_into(link, source)
    if comfy_data_link is not None:
        link_into(comfy_data_link, source)
    return how

for line in os.fdopen(3):
    parts = line.split()
    if not parts:
        continue
    group, rel, size, shared, hf_repo, hf_file = parts
    if group not in groups:
        continue
    try:
        if mode == "verify":
            folder, name = rel.split("/", 1)
            if group == "tela" and name not in health["models"][folder]:
                raise ValueError("Tela 未枚举")
            loader, field = loaders[folder]
            if loader not in info:
                if folder == "latent_upscale_models" and private_nodes != "1":
                    print("跳过校验(未装私有节点)", rel)
                    continue
                raise ValueError(f"缺少加载器 {loader}")
            spec = info[loader]["input"]["required"][field]
            choices = spec[0] if isinstance(spec[0], list) else spec[1]["options"]
            if name not in choices:
                raise ValueError("加载器未枚举")
            print("已就位", rel)
        else:
            how = restore(rel, int(size), shared, hf_repo, hf_file)
            print("已就位", rel, f"({how})")
    except Exception as exc:
        print("待补", rel, str(exc) if type(exc) is ValueError else type(exc).__name__)
        errors.append(rel)
sys.exit(bool(errors))
PY
}

if ((verify)); then assets verify; exit; fi
[[ -d $data ]] || mkdir -p "$data"
mkdir -p "$state" "$data/models" "$data/tmp"
export TMPDIR="$data/tmp" HF_HOME="$data/hf-cache"

install_private_nodes() {
  if [[ ! -d $comfy/custom_nodes/ComfyUI-H3-upgrade-kit/.git && ! -d $comfy/custom_nodes/ComfyUI-H3-upgrade-kit ]]; then
    git clone --depth 1 https://github.com/flywhale-666/ComfyUI-H3-upgrade-kit.git "$comfy/custom_nodes/ComfyUI-H3-upgrade-kit"
  fi
  if [[ -n ${PRIVATE_ASSETS_HF_REPO:-} ]]; then
    "$py" - "$comfy/custom_nodes" <<'NODES_PY'
import io, os, shutil, sys, tarfile, urllib.request
from pathlib import Path

nodes_dir = Path(sys.argv[1])
repo = os.environ["PRIVATE_ASSETS_HF_REPO"].strip()
tok = os.getenv("HF_TOKEN", "").strip()
endpoints = [
    os.getenv("HF_ENDPOINT", "https://hf-mirror.com").strip().rstrip("/"),
    "https://huggingface.co",
]
headers = {"User-Agent": "aigc-director-studio-autodl/1.0"}
if tok:
    headers["Authorization"] = f"Bearer {tok}"

for pkg_name, tar_rel in [
    ("comfyui-ki-nodes", "custom_nodes/comfyui-ki-nodes.tar.gz"),
    ("ComfyUI-YCNodes-MiniMax-H3", "custom_nodes/ComfyUI-YCNodes-MiniMax-H3.tar.gz"),
]:
    target = nodes_dir / pkg_name
    if target.is_dir() and (target / "__init__.py").is_file():
        print("插件已存在", pkg_name)
        continue
    raw = None
    last_err = None
    for ep in dict.fromkeys(e for e in endpoints if e.startswith("http")):
        try:
            req = urllib.request.Request(f"{ep}/{repo}/resolve/main/{tar_rel}", headers=headers)
            with urllib.request.urlopen(req, timeout=120) as r:
                raw = r.read()
            break
        except Exception as exc:
            last_err = exc
    if raw is None:
        raise SystemExit(f"拉取私有插件 {pkg_name} 失败: {last_err}")
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as tf:
        for member in tf.getmembers():
            p = Path(member.name)
            if p.is_absolute() or ".." in p.parts:
                raise SystemExit(f"非法 tar 路径: {member.name}")
        tf.extractall(nodes_dir)
    if not (target / "__init__.py").is_file():
        raise SystemExit(f"解压后缺少 {pkg_name}/__init__.py")
    print("私有插件已安装", pkg_name)
NODES_PY
  fi
}

install_policy() {
  mkdir -p "$comfy/custom_nodes/autodl_h3_policy"
  cat > "$comfy/custom_nodes/autodl_h3_policy/__init__.py" <<'POLICY'
from server import PromptServer


def bypass_sage(request):
    graph = request.get("prompt", {})
    for node_id, node in list(graph.items()):
        if node.get("class_type") != "MiniMaxH3MemoryEfficientSageAttentionPatch":
            continue
        upstream = node["inputs"]["model"]
        for consumer in graph.values():
            for field, value in consumer["inputs"].items():
                if value == [node_id, 0]:
                    consumer["inputs"][field] = upstream
        del graph[node_id]
        print("H3 SageAttention bypass", node_id, flush=True)
    return request


PromptServer.instance.add_on_prompt_handler(bypass_sage)
NODE_CLASS_MAPPINGS = {}
POLICY
}

start_comfy() {
  exec 9>"$state/start.lock"
  flock -n 9 || die '另一次启动正在进行'
  assets sync
  if ((tela)); then
    "$py" "$state/merge_tela_hybrid.py" "$comfy/models/diffusion_models" --output-dir "$data/models/diffusion_models"
  fi
  flags=(--use-pytorch-cross-attention)
  help=$("$py" "$comfy/main.py" --help 2>&1 || true)
  for arg in "$@"; do
    if [[ $arg == --fast-disk && $help != *--fast-disk* ]]; then
      echo '当前版本跳过 --fast-disk'
    else
      flags+=("$arg")
    fi
  done
  if [[ -f /root/autodl-tmp/comfy-data/extra_model_paths.yaml ]] && [[ $help == *--extra-model-paths-config* ]]; then
    flags+=(--extra-model-paths-config /root/autodl-tmp/comfy-data/extra_model_paths.yaml)
  fi
  port_6006_pids() {
    "$py" - <<'PORT_PY'
import os
from pathlib import Path

inodes = set()
for table in ("/proc/net/tcp", "/proc/net/tcp6"):
    try:
        for line in Path(table).read_text(encoding="utf-8", errors="ignore").splitlines()[1:]:
            cols = line.split()
            if len(cols) >= 10 and cols[3] == "0A" and int(cols[1].split(":")[1], 16) == 6006:
                inodes.add(cols[9])
    except OSError:
        pass
if not inodes:
    raise SystemExit(0)
found = []
for pid_dir in Path("/proc").iterdir():
    if not pid_dir.name.isdigit():
        continue
    try:
        for fd in (pid_dir / "fd").iterdir():
            try:
                link = os.readlink(fd)
            except OSError:
                continue
            if link.startswith("socket:[") and link[8:-1] in inodes:
                found.append(pid_dir.name)
                break
    except OSError:
        pass
print("\n".join(sorted(set(found))))
PORT_PY
  }
  pids=$(port_6006_pids)
  if [[ -n $pids ]]; then
    old=$(cat "$state/pid" 2>/dev/null || true)
    for pid in $pids; do
      cmd_flat=$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)
      if [[ $pid != "$old" && $cmd_flat != *main.py* && $cmd_flat != *runtime_control.py* && $cmd_flat != *cloud_gateway_6006.py* ]]; then
        die "6006 已被非 ComfyUI 服务占用 (pid=$pid): $cmd_flat"
      fi
    done
    # Stop AutoDL.Art launcher/proxy + any prior ComfyUI instance cleanly before direct bind
    for pat in 'runtime_boot\.sh' 'runtime_control\.py' 'main\.py.*(--port|listen)'; do
      for mpid in $(pgrep -f "$pat" 2>/dev/null || true); do
        kill -TERM "$mpid" 2>/dev/null || true
      done
    done
    for pid in $pids; do kill -TERM "$pid" 2>/dev/null || true; done
    for _ in {1..20}; do
      if [[ -z $(port_6006_pids) ]] && ! pgrep -f 'main\.py.*(--port|listen)' >/dev/null 2>&1; then break; fi
      sleep 1
    done
    if [[ -n $(port_6006_pids) ]]; then
      for pid in $(port_6006_pids); do kill -KILL "$pid" 2>/dev/null || true; done
      sleep 1
    fi
    for mpid in $(pgrep -f 'main\.py.*(--port|listen)' 2>/dev/null || true); do
      kill -KILL "$mpid" 2>/dev/null || true
    done
    [[ -z $(port_6006_pids) ]] || die '旧服务未退出'
  fi
  echo $$ > "$state/pid"
  echo 'SageAttention policy=bypass, PyTorch attention'
  out_dir="$data/output"
  if [[ -d /root/autodl-tmp/comfy-data/output ]]; then
    out_dir="/root/autodl-tmp/comfy-data/output"
  fi
  if [[ -f $state/cloud_gateway_6006.py ]]; then
    mkdir -p /root/.tela
    ln -sfnT "$comfy/models" /root/.tela/models
    "$py" "$comfy/main.py" "${flags[@]}" --listen 127.0.0.1 --port 8188 --output-directory "$out_dir" 9>&- &
    comfy_pid=$!
    "$py" "$state/cloud_gateway_6006.py" --tela-models "$comfy/models" --work-dir "$data/tela-work" 9>&- &
    gateway_pid=$!
    trap 'kill -TERM "$comfy_pid" "$gateway_pid" 2>/dev/null || true; wait || true' EXIT
    trap 'exit 143' TERM INT
    exec 9>&-
    wait -n "$comfy_pid" "$gateway_pid"
    exit $?
  fi
  exec "$py" "$comfy/main.py" "${flags[@]}" --listen 0.0.0.0 --port 6006 --output-directory "$out_dir" 9>&-
}

if ((start)); then
  start_comfy "$@"
  exit $?
fi

if [[ ! -f $comfy/main.py ]]; then
  [[ $(stat -c %d "$data") != "$(stat -c %d /root)" || ${ALLOW_SHARED_DISK:-0} == 1 ]] || die '缺少独立数据盘'
  if [[ -f /etc/network_turbo ]]; then
    # shellcheck disable=SC1091
    source /etc/network_turbo >/dev/null 2>&1 || true
  fi
  clone_args=(--depth 1)
  if [[ -n $tag ]]; then clone_args+=(--branch "$tag"); fi
  git clone "${clone_args[@]}" https://github.com/Comfy-Org/ComfyUI.git "$comfy"
  if [[ -n $commit ]]; then
    git -C "$comfy" rev-parse --verify "$commit^{commit}" >/dev/null 2>&1 || git -C "$comfy" fetch origin "$commit"
    git -C "$comfy" checkout --detach "$commit"
  fi
  "$py" -c 'import torch,importlib.metadata as m; print("\n".join(n+"=="+m.version(n) for n in ("torch","torchvision","torchaudio") if n in m.packages_distributions()))' > "$state/constraints"
  "$py" -m pip install --no-cache-dir -c "$state/constraints" -r "$comfy/requirements.txt"
fi

if [[ ! -d $comfy/custom_nodes/ComfyUI-KJNodes ]]; then
  if [[ -f /etc/network_turbo ]]; then
    # shellcheck disable=SC1091
    source /etc/network_turbo >/dev/null 2>&1 || true
  fi
  git clone --depth 1 https://github.com/kijai/ComfyUI-KJNodes.git "$comfy/custom_nodes/ComfyUI-KJNodes"
  "$py" -c 'import torch,importlib.metadata as m; print("\n".join(n+"=="+m.version(n) for n in ("torch","torchvision","torchaudio") if n in m.packages_distributions()))' > "$state/constraints"
  "$py" -m pip install --no-cache-dir -c "$state/constraints" -r "$comfy/custom_nodes/ComfyUI-KJNodes/requirements.txt"
fi

if ((private_nodes)); then
  install_private_nodes
fi

install_policy
"$py" -m pip cache purge >/dev/null 2>&1 || true
apt-get clean >/dev/null 2>&1 || true

echo "$comfy" > "$state/comfy_dir"
echo "$py" > "$state/python"
echo "$krea $moss $private_nodes $tela" > "$state/groups"
gateway_src="$(dirname "$0")/cloud_gateway_6006.py"
if [[ -f $gateway_src && ! $gateway_src -ef $state/cloud_gateway_6006.py ]]; then
  install -m 755 "$gateway_src" "$state/cloud_gateway_6006.py"
fi
if ((tela)); then
  merge_src="$(dirname "$0")/merge_tela_hybrid.py"
  if [[ ! $merge_src -ef $state/merge_tela_hybrid.py ]]; then
    install -m 755 "$merge_src" "$state/merge_tela_hybrid.py"
  fi
  cuda=${TELA_CUDA:-}
  if [[ -z $cuda ]]; then
    driver=$(nvidia-smi --query-gpu=driver_version --format=csv,noheader,nounits 2>/dev/null || true)
    cuda=cu128
    if [[ $driver =~ ^([0-9]+)(\.|$) ]] && (( BASH_REMATCH[1] >= 580 )); then cuda=cu134; fi
  fi
  case "$cuda" in
    cu134) digest=fbcdf164e011e9f9678e4fa904cd99042be86e6e94039c58c97a2872a6727886 ;;
    cu128) digest=b3bcdfdaec08f4148c8a8e7e1228def7788dd4d0a893421bc4e14ba1d374ecc9 ;;
    *) echo 'TELA_CUDA must be cu134 or cu128' >&2; exit 1 ;;
  esac
  (
    archive=$(mktemp)
    trap 'rm -f "$archive"' EXIT
    curl -fL --retry 3 "https://github.com/sfumato-ai/tela/releases/download/v0.5.22/tela-linux-x86_64-$cuda.tar.gz" -o "$archive"
    echo "$digest  $archive" | sha256sum -c -
    tar -xzf "$archive" -C /usr/local
    ldconfig /usr/local/lib
    /usr/local/bin/tela --version
  )
  mkdir -p /root/.tela
  ln -sfnT "$comfy/models" /root/.tela/models
fi
if [[ ! "$0" -ef "$state/bake.sh" ]]; then install -m 755 "$0" "$state/bake.sh"; fi
cat > /root/start_comfyui_6006.sh <<'START'
#!/usr/bin/env bash
exec /root/.autodl-comfy/bake.sh --start "$@"
START
chmod 755 /root/start_comfyui_6006.sh

df -h / "$data"
used=$(df -B1 --output=used / | tail -1)
((used < 25000000000)) || echo "警告: 系统盘已用 $(numfmt --to=iec "$used")" >&2

log="$data/comfy-6006.log"
nohup /root/start_comfyui_6006.sh >"$log" 2>&1 </dev/null &
pid=$!
echo "日志 $log"
while kill -0 "$pid" 2>/dev/null; do
  if [[ $(cat "$state/pid" 2>/dev/null || true) == "$pid" ]] && curl -fsS "${gateway_headers[@]}" --max-time 3 http://127.0.0.1:6006/system_stats >/dev/null 2>&1; then
    tail -n 60 "$log"
    assets verify
    df -h / "$data"
    exit
  fi
  sleep 2
done
tail -80 "$log"
die '启动失败'
