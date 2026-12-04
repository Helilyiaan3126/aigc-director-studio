# AutoDL 基础镜像固化与主备验收

十分钟指维护者的操作时间。首次下载、GPU 推理、保存镜像和跨区分发另计。主机和备用机各留一份验收记录，填上日期、区域、镜像版本、系统盘已用量、图片和视频文件名。

## 首期云端上线清单（6 套主力工作流）

默认 `base` 组一次齐备首期全部 6 套主力工作流所需的 13 个权重（优先 0 字节挂载 `/.autodl` 共享盘，缺件自动走 `hf-mirror.com` / `huggingface.co` 断点续传或 `EXTRA_MODELS_BASE_URL`）：

- **480P 极速试片**：`cobijada_480p`（Cobijada 8 步三 LoRA Ref2VA，`864×480` / `480×864` / `640×640`，可选顺手 2K）
- **768P 视频主力**：`local_cobijada_768p`（Cobijada 8 步三 LoRA Ref2VA，`1344×768` / `768×1344`）
- **首帧锁死**：`fl2va_8step`（FL2VA 8 步 I2VA，`1344×768` / `768×1344`）
- **2K 超分**：`relayvsr_2k`（RelayVSR x2 INT8 + Flash VAE x2 + Lanczos 2K 保音轨）
- **H3 Image 文生图 / 编辑**：`h3_image_t2i`、`h3_image_edit`（云端 `minimax_h3_image_pruned_int8_convrot` + `qwen3vl_32b_minimax_h3_int8_convrot`，与视频共用 32B 编码器）

> **关于 HF Token 与私有插件**：朋友本地只连你的 AutoDL 6006 网址，**不需要也不应分发任何 HF Token**。13 个基础权重里 12 个都在公开免登录 HF 仓，仅 `H3_speed_slider_1.1.safetensors` 和私有插件包（`--with-private-nodes` 选装 `comfyui-ki-nodes`、`ComfyUI-YCNodes-MiniMax-H3`、`ComfyUI-H3-upgrade-kit`）若未命中 `/.autodl/`，才由维护者在部署当次命令行临时注入 `PRIVATE_ASSETS_HF_REPO` 与 `HF_TOKEN` 拉取，装入私有镜像后即可清除凭证，绝不进入公开仓库。

## 选实例与固化（约 3 分钟）

- [ ] **实例选型**：优先使用 **AutoDL.Art 应用实例**（如 `ComfyUI中文整合版`，确定挂载 `/.autodl` 共享模型池；基础系统盘按 0.10 元/日计费，连续关机释放周期为 60 天）；若选 **AutoDL 普通按量容器**（官方 PyTorch + CUDA 镜像，默认盘关机零静态费、15 天保活），需核对 30 GB 系统盘、独立挂载的数据盘 `/root/autodl-tmp`，并先确认 `/.autodl` 在该区是否存在，不存在时提前扩容数据盘供 HF 断点续传落盘。[Art 应用实例](https://autodl.art/docs/app/) · [普通容器保留规则](https://www.autodl.com/docs/instance_data/)
- [ ] 把 `bake_autodl_base_image.sh` 上传到主机的 `/root`，在带 GPU 的终端执行 `bash /root/bake_autodl_base_image.sh`（如需预装私有自定义节点，加 `--with-private-nodes` 并临时传入 `PRIVATE_ASSETS_HF_REPO` 与 `HF_TOKEN`；如需另配 Krea2/MOSS，追加 `--with-krea2` / `--with-moss` / `--with-all`）。
- [ ] 如需加速或自建源兜底，可在单次命令行注入 `HF_ENDPOINT`、`HF_TOKEN` 或 `EXTRA_MODELS_BASE_URL`（仅运行时注入，勿写入仓库文件）。普通容器未命中 `/.autodl` 时需确保数据盘空余空间充足（`base` 13 个权重约 99 GB）。
- [ ] 核对脚本输出的“已就位”列表和节点列表。运行 `df -h / /root/autodl-tmp`，确保系统盘未被权重撑爆。运行 `bash /root/bake_autodl_base_image.sh --verify`，退出码应为 0（检查全部 13 个 `base` 权重与全部视频/超分/生图节点）。

## 主机跑一图一视频一超分（约 3 分钟操作）

- [ ] 本地配置 `.env.local` 的 `REMOTE_COMFY_PRIMARY_URL`（通过 `node scripts/studio.mjs set-remote --primary <6006地址>`），启动本地工作台并在前端运行：
  1. `h3_image_t2i` 文生图 + `h3_image_edit` 多图编辑（确认回传 PNG 清晰且无“找不到模型”报错）；
  2. `cobijada_480p`（480P 极速试片）与 `local_cobijada_768p`（768P 主力）及 `fl2va_8step`；观察 `/root/autodl-tmp/comfy-6006.log`，确认有 `H3 SageAttention bypass` 日志且成片含音轨；
  3. 触发一次 `relayvsr_2k`（2K 超分），核对 2560×1440 MP4 成品及音轨直通。

## 私有镜像与备用机冷启（约 3 分钟操作）

- [ ] 保存主实例系统盘到「我的 → 镜像」，选择私有可见，记录版本。系统盘包含 ComfyUI、节点、软链、启动器和所选模型清单。平台只打包系统盘，`/root/autodl-tmp` 上的权重和输出需单独保管。
- [ ] **【自动开机必配】** 在 AutoDL 控制台给主、备实例配置开机自启命令 `/root/start_comfyui_6006.sh >> /root/autodl-tmp/comfy-6006.log 2>&1`（或将上述固化好开机脚本的系统盘存为镜像再建 Pro 实例），确保朋友端通过 Pro API `power_on` 后零 SSH 自动在 6006 端口拉起 ComfyUI。启动器每次开机重查 `/.autodl` 与数据盘、补齐缺件，再直连监听 `0.0.0.0:6006`。
- [ ] 备用机完成一次实际关机再有卡开机，运行 `bash /root/.autodl-comfy/bake.sh --verify`，确认退出码为 0。

## 日常切换（约 1 分钟）

- [ ] 记好两台实例最后开机日期：普通容器连续关机 15 天前安排一次无卡保活开机；AutoDL.Art 应用实例连续关机释放周期为 60 天。每次验收或切换完务必确认实例已关机停表。
- [ ] 如走推荐的 **AutoDL Pro API 自动开机模式**，把 `AUTODL_TOKEN` 与主/备 `instance_uuid` 私信发给朋友（一次写入 `.env.local` 即可，支持主实例无库存自动切备实例、报错保机与空闲 20 分钟自动停表）；如临时走静态 6006 地址模式，重开后把新 6006 公网地址私发给朋友运行 `node scripts/studio.mjs set-remote --primary <地址>` 更新。
