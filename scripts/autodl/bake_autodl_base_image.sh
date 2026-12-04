#!/usr/bin/env bash
# AutoDL ordinary container, with a separate data disk. Run as root.
set -euo pipefail
export PYTHONUTF8=1 PYTHONUNBUFFERED=1
comfy=/root/ComfyUI
data=/root/autodl-tmp
state=/root/.autodl-comfy
die() { echo "$*" >&2; exit 1; }
krea=0 moss=0 verify=0 start=0 commit=
while (($#)); do
  case "$1" in
    --with-krea2) krea=1 ;;
    --with-moss) moss=1 ;;
    --with-all) krea=1; moss=1 ;;
    --verify) verify=1 ;;
    --comfy-commit) [[ ${2:-} =~ ^[a-fA-F0-9]{7,40}$ ]] || die '需要 ComfyUI commit SHA'; commit=$2; shift ;;
    --start) start=1; shift; break ;;
    *) die "未知参数 $1" ;;
  esac
  shift
done
if [[ -f $state/python ]]; then py=$(<"$state/python"); else py=$(command -v python); fi
# Save the chosen profile in the image. Verify can additionally request optional groups.
if ((start || verify)) && [[ -f $state/groups ]]; then
  read -r saved_krea saved_moss < "$state/groups"
  ((krea |= saved_krea, moss |= saved_moss, 1))
fi
manifest() {
  cat <<'MODELS'
base diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors 20970379616 /.autodl/Comfy-Org/MiniMax-H3/diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors
base text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors 27141342152 /.autodl/Comfy-Org/MiniMax-H3/text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors
base vae/minimax_h3_video_vae_fp16.safetensors 5207808496 /.autodl/Comfy-Org/MiniMax-H3/vae/minimax_h3_video_vae_fp16.safetensors
base vae/minimax_h3_audio_vae_fp32.safetensors 605254808 /.autodl/Comfy-Org/MiniMax-H3/vae/minimax_h3_audio_vae_fp32.safetensors
base loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors 1956193000 /.autodl/34/96/d1/3496d1ffa7bedbbb2513f541b94dfc27
base diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors 20979314802 /.autodl/e8/07/8a/e8078ad3bbe7c590efc2fef677f8ac7f
base vae/minimax_h3_image_vae_fp16.safetensors 1168505312 /.autodl/f3/0e/e3/f30ee3edb1b41c7799833bbd92556a62
krea diffusion_models/krea2_turbo_int8_convrot.safetensors 13492686496 /.autodl/d8/1a/6f/d81a6f83e8acf36fe43fc7cd361a8ff2
krea text_encoders/qwen3vl_4b_int8_convrot.safetensors 4858559240 /.autodl/2f/56/c9/2f56c9fcf611872953379be20ab11197
krea vae/qwen_image_vae.safetensors 253806246 /.autodl/circlestone-labs/Anima/split_files/vae/qwen_image_vae.safetensors
krea loras/krea2_style_reference.safetensors 457111760 /.autodl/13/62/0f/13620f1f1668828e2f933634293b488c
moss diffusion_models/moss_image_sft_int8_convrot.safetensors 0 -
moss text_encoders/qwen3.5_9b_int8_convrot.safetensors 0 -
moss vae/flux2-vae.safetensors 0 -
moss loras/moss_image_sft_4step_v2.0.safetensors 0 -
moss loras/moss_image_sft_banding_fix_L37-41_bf16.safetensors 0 -
MODELS
}
assets() {
  "$py" - "$1" "$krea" "$moss" 3< <(manifest) <<'PY'
import json, os, shutil, struct, sys, tempfile, urllib.request
from pathlib import Path

mode, krea, moss = sys.argv[1:]
groups = {"base"} | ({"krea"} if krea == "1" else set()) | ({"moss"} if moss == "1" else set())
root = Path("/root/autodl-tmp/models")
loaders = {"diffusion_models": ("UNETLoader", "unet_name"), "vae": ("VAELoader", "vae_name"),
           "text_encoders": ("CLIPLoader", "clip_name"), "loras": ("LoraLoaderModelOnly", "lora_name")}
errors = []
if mode == "verify":
    with urllib.request.urlopen("http://127.0.0.1:6006/object_info", timeout=30) as response:
        info = json.load(response)
    nodes = "MiniMaxH3ImageToVideo MiniMaxH3SigmaShift MiniMaxH3ImageConditioning VAEDecodeAudio CreateVideo SaveVideo SaveImage BasicGuider SamplerCustomAdvanced KSampler CLIPLoader VAELoader UNETLoader LoraLoaderModelOnly"
    if "moss" in groups:
        nodes += " EmptyFlux2LatentImage"
    for node in nodes.split():
        print("节点", node, "OK" if node in info else "缺失")
        if node not in info:
            errors.append(node)

def valid(path, size):
    if not path.is_file() or (size and path.stat().st_size != size):
        return False
    try:
        with path.open("rb") as stream:
            length, = struct.unpack("<Q", stream.read(8))
            if not 2 <= length <= 100_000_000:
                return False
            header = json.loads(stream.read(length))
            end = max(v["data_offsets"][1] for k,v in header.items() if k != "__metadata__")
            return end + length + 8 == path.stat().st_size
    except (ValueError, KeyError, TypeError, struct.error):
        return False

def restore(rel, size, shared):
    dest = root / rel
    link = Path("/root/ComfyUI/models") / rel
    source = Path(shared)
    if shared == "-" or not valid(source, size):
        source = dest
        if not valid(dest, size):
            base = os.getenv("EXTRA_MODELS_BASE_URL", "").rstrip("/")
            if not base.startswith("https://"):
                raise ValueError("请注入 EXTRA_MODELS_BASE_URL 或预置同名文件")
            dest.parent.mkdir(parents=True, exist_ok=True)
            with urllib.request.urlopen(base + "/" + rel, timeout=120) as response:
                count = int(response.headers.get("Content-Length") or size)
                if not count or (size and count != size):
                    raise ValueError("远程长度缺失或不符")
                if shutil.disk_usage(dest.parent).free < count + 512 * 1024**2:
                    raise ValueError("数据盘空间不足")
                with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as out:
                    tmp = Path(out.name)
                    try:
                        remaining = count
                        while remaining:
                            chunk = response.read(min(8 * 1024**2, remaining))
                            if not chunk:
                                raise ValueError("下载中断")
                            out.write(chunk)
                            remaining -= len(chunk)
                        out.flush()
                        if response.read(1) or not valid(tmp, size):
                            raise ValueError("权重文件不完整")
                        os.replace(tmp, dest)
                    finally:
                        tmp.unlink(missing_ok=True)
    link.parent.mkdir(parents=True, exist_ok=True)
    if link.is_symlink() and link.readlink() == source:
        return
    if link.is_symlink():
        link.unlink()
    link.symlink_to(source)

for line in os.fdopen(3):
    group, rel, size, shared = line.split()
    if group not in groups:
        continue
    try:
        if mode == "verify":
            folder, name = rel.split("/")
            loader, field = loaders[folder]
            spec = info[loader]["input"]["required"][field]
            choices = spec[0] if isinstance(spec[0], list) else spec[1]["options"]
            if name not in choices:
                raise ValueError("加载器未枚举")
        else:
            restore(rel, int(size), shared)
        print("已就位", rel)
    except Exception as exc:
        # Network exceptions can contain a signed URL.
        print("待补", rel, str(exc) if type(exc) is ValueError else type(exc).__name__)
        errors.append(rel)
sys.exit(bool(errors))
PY
}
if ((verify)); then assets verify; exit; fi
[[ -d $data && $(stat -c %d "$data") != "$(stat -c %d /root)" ]] || die '缺少独立数据盘'
mkdir -p "$state" "$data/models" "$data/tmp"
export TMPDIR="$data/tmp" HF_HOME="$data/hf-cache"
if ((start)); then
  exec 9>"$state/start.lock"
  flock -n 9 || die '另一次启动正在进行'
  assets sync
  flags=(--use-pytorch-cross-attention)
  help=$("$py" "$comfy/main.py" --help)
  for arg in "$@"; do
    if [[ $arg == --fast-disk && $help != *--fast-disk* ]]; then
      echo '当前版本跳过 --fast-disk'
    else
      flags+=("$arg")
    fi
  done
  listeners() { ss -H -ltnp 'sport = :6006'; }
  current=$(listeners)
  if [[ -n $current ]]; then
    old=$(cat "$state/pid" 2>/dev/null || true)
    [[ $old =~ ^[0-9]+$ && $current == *"pid=$old,"* ]] && grep -Fxq "$comfy/main.py" < <(tr '\0' '\n' < "/proc/$old/cmdline") || die "6006 已被其他服务占用：$current"
    kill -TERM "$old"
    for _ in {1..30}; do [[ -z $(listeners) ]] && break; sleep 1; done
    [[ -z $(listeners) ]] || die '旧服务未退出'
  fi
  echo $$ > "$state/pid"
  echo 'SageAttention policy=bypass, PyTorch attention'
  exec "$py" "$comfy/main.py" "${flags[@]}" --listen 0.0.0.0 --port 6006 --output-directory "$data/output" 9>&-
fi
clone() {
  if [[ ! -d $2/.git ]]; then git clone --depth 1 "$1" "$2"; fi
  [[ $(git -C "$2" remote get-url origin) == "$1" ]] || die "非预期仓库 $2"
}
clone https://github.com/Comfy-Org/ComfyUI.git "$comfy"
if [[ -n $commit ]]; then
  git -C "$comfy" rev-parse --verify "$commit^{commit}" >/dev/null 2>&1 || git -C "$comfy" fetch origin "$commit"
  git -C "$comfy" checkout --detach "$commit"
fi
clone https://github.com/kijai/ComfyUI-KJNodes.git "$comfy/custom_nodes/ComfyUI-KJNodes"
# Preserve the CUDA-enabled torch stack supplied in the base image.
"$py" -c 'import torch,importlib.metadata as m; print("\n".join(n+"=="+m.version(n) for n in ("torch","torchvision","torchaudio") if n in m.packages_distributions()))' > "$state/constraints"
"$py" -m pip install --no-cache-dir -c "$state/constraints" -r "$comfy/requirements.txt" -r "$comfy/custom_nodes/ComfyUI-KJNodes/requirements.txt"
"$py" -m pip cache purge >/dev/null || true
apt-get clean
# Apply the bypass to submitted API graphs as well as the server attention backend.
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
echo "$py" > "$state/python"
echo "$krea $moss" > "$state/groups"
if [[ ! "$0" -ef "$state/bake.sh" ]]; then install -m 755 "$0" "$state/bake.sh"; fi
cat > /root/start_comfyui_6006.sh <<'START'
#!/usr/bin/env bash
exec /root/.autodl-comfy/bake.sh --start "$@"
START
chmod 755 /root/start_comfyui_6006.sh
df -h / "$data"
used=$(df -B1 --output=used / | tail -1)
((used < 25000000000)) || die '系统盘已用达到 25 GB'
log="$data/comfy-6006.log"
nohup /root/start_comfyui_6006.sh >"$log" 2>&1 </dev/null &
pid=$!
echo "日志 $log"
while kill -0 "$pid" 2>/dev/null; do
  if [[ $(cat "$state/pid" 2>/dev/null || true) == "$pid" ]] && curl -fsS --max-time 3 http://127.0.0.1:6006/system_stats >/dev/null 2>&1; then
    cat "$log"
    assets verify
    df -h / "$data"
    exit
  fi
  sleep 2
done
tail -80 "$log"
die '启动失败'
