# AutoDL 基础镜像固化与主备验收

十分钟指维护者的操作时间。首次下载、GPU 推理、保存镜像和跨区分发另计。主机和备用机各留一份验收记录，填上日期、区域、镜像版本、系统盘已用量、图片和视频文件名。

## 现役云端上线清单（7 套默认启用主力工作流）

默认 `base` 组齐备全部现役主力工作流所需的官方底座、Cobijada 混合底座与加速权重（优先 0 字节挂载 `/.autodl` 共享盘，缺件自动走 `hf-mirror.com` / `huggingface.co` 断点续传或 `EXTRA_MODELS_BASE_URL`）：

- **480P 极速试片**：`cloud_u32_480p`（Cobijada 混合底座 + U32 单程全 480P 8+1=9 步 `t=9` `lowres_scale=1.0`，`ref_image_size` 默认 `match`，支持可选首尾帧 `MiniMaxH3AddGuide` + 1–9 张参考图，`864×480` / `480×864` / `640×640`，默认关闭 2K）
- **768P 视频主力**：`cloud_u32_768p`（Cobijada 混合底座 + U32 10+1=11 步 SelfLift `0.6x t=5` + Sol-Attn `0.2–0.85` + `Motion_Repair_V2=0.25`，节点 `20` 为 `ki_MiniMaxH3ReferenceToVideo` 默认 `1.6`，支持可选首尾帧 `MiniMaxH3AddGuide` + 1–9 张参考图，`1344×768` / `768×1344` / `1024×1024`，默认关闭 2K）
- **1080P 高清出片**：`cloud_u32_1080p`（Cobijada 混合底座 + U32 10+1=11 步 SelfLift `0.5x t=6` + Sol-Attn `0.2–0.9` + `Motion_Repair_V2=0.25`，`ref_image_size` 默认 `match`，支持可选首尾帧 `MiniMaxH3AddGuide`，`1920×1088` / `1088×1920`，**默认开启顺手 2K**）
- **首帧锁死**：`fl2va_8step`（FL2VA 8 步 I2VA，`1344×768` / `768×1344`）
- **独立 2K 超分**：`relayvsr_2k`（RelayVSR x2 INT8 + Flash VAE x2 + Lanczos 2K 保音轨，支持 `16:9` / `9:16` / `1:1`）
- **H3 Image 文生图 / 编辑（无 Codex 时备用）**：`h3_image_t2i`、`h3_image_edit`（云端 `minimax_h3_image_pruned_int8_convrot` + `qwen3vl_32b_minimax_h3_int8_convrot`）

> **关于 HF Token 与私有插件**：朋友本地只连你的 AutoDL 6006 网址，**不需要也不应分发任何 HF Token**。U32 与核心基础权重里绝大部分都在 `/.autodl` 共享盘或公开免登录 HF 仓；仅 `minimax_h3_turbo_v4_step600_ema.safetensors`、`minimax_h3_latent_upscaler_3d_bf16.safetensors`、`H3_speed_slider_1.1.safetensors` 和私有插件包（`--with-private-nodes` 选装 `comfyui-ki-nodes`、`ComfyUI-YCNodes-MiniMax-H3`、`ComfyUI-H3-upgrade-kit`）若未命中 `/.autodl/`，才由维护者在部署当次命令行临时注入 `PRIVATE_ASSETS_HF_REPO` 与 `HF_TOKEN` 拉取，装入私有镜像后即可清除凭证，绝不进入公开仓库。

## 轻量化云端换流与增量补件（高频调参无需重打镜像）

- **纯本地秒改（零动云端）**：因为引擎每次编译出完整 JSON 派发，平时调采样步数、Sigma、LoRA 强度（如 `motion_repair_strength`、`lowres_scale`、`transition_step`）、换已挂载底模/LoRA 组合、调整分辨率或新增仅用已有节点的 `.api.json`，**只需在本地修改 `engine/profiles/`，即刻生效，不用重启云端也不用重打包镜像**。
- **一键远端预检（校验任意工作流缺什么）**：运行本地预检命令（默认不唤醒休眠显卡；仅当主/备实例运行中或显式传 `--url` 时连云端 `/object_info`）：
  ```bash
  node scripts/studio.mjs check-workflow                 # 校验全部当前启用工作流
  node scripts/studio.mjs check-workflow cloud_u32_768p  # 校验单个 profile 或自定义 .api.json
  ```
  自动排查缺失 `class_type`、未挂载模型/LoRA/Upscaler 权重与非法下拉枚举值（如假枚举 `"original"`）。
- **云端增量补件（免重做整套镜像）**：当预检只报缺 1–2 个小权重或新增 1 个节点包时，直接向运行中云端实例推送执行 [scripts/autodl/patch_cloud_assets.sh](../scripts/autodl/patch_cloud_assets.sh)：
  ```bash
  bash /tmp/patch_cloud_assets.sh --preset u32 --restart --verify-u32
  # 或单补指定模型/节点：
  # bash /tmp/patch_cloud_assets.sh --add-model "loras/xxx.safetensors|<bytes>|/.autodl/...|<hf_repo>|<hf_file>" --restart
  # bash /tmp/patch_cloud_assets.sh --add-node-git "https://github.com/..." --restart
  ```
  脚本会自动扫描实例内全部 ComfyUI 可写模型目录（优先 `/.autodl` 0 字节软链）、安全重启 ComfyUI 并复核 `/object_info`；仅在大版本节点稳定后，再按需保存一次系统盘镜像。

## 选实例与固化（约 3 分钟）

- [ ] **实例选型**：优先使用 **AutoDL.Art 应用实例**（如 `ComfyUI中文整合版`，确定挂载 `/.autodl` 共享模型池；基础系统盘按 0.10 元/日计费，连续关机释放周期为 60 天）；若选 **AutoDL 普通按量容器**（官方 PyTorch + CUDA 镜像，默认盘关机零静态费、15 天保活），需核对 30 GB 系统盘、独立挂载的数据盘 `/root/autodl-tmp`，并先确认 `/.autodl` 在该区是否存在，不存在时提前扩容数据盘供 HF 断点续传落盘。[Art 应用实例](https://autodl.art/docs/app/) · [普通容器保留规则](https://www.autodl.com/docs/instance_data/)
- [ ] 把 `cloud_gateway_6006.py` 和 `bake_autodl_base_image.sh` 上传到主机的 `/root`，在带 GPU 的终端执行 `bash /root/bake_autodl_base_image.sh --with-private-nodes`（如需另配 Krea2/MOSS，追加 `--with-krea2` / `--with-moss` / `--with-all`）。
- [ ] 如需加速或自建源兜底，可在单次命令行注入 `HF_ENDPOINT`、`HF_TOKEN` 或 `EXTRA_MODELS_BASE_URL`（仅运行时注入，勿写入仓库文件）。普通容器未命中 `/.autodl` 时需确保数据盘空余空间充足。
- [ ] 核对脚本输出的“已就位”列表和节点列表。运行 `df -h / /root/autodl-tmp`，确保系统盘未被权重撑爆。运行 `bash /root/bake_autodl_base_image.sh --verify`，退出码应为 0（检查全套 U32/FL2VA/RelayVSR/H3-Image 权重与节点）。

## 主机跑图、视频与超分（约 3 分钟操作）

- [ ] 本地配置 `.env.local` 后启动本地工作台，运行 `node scripts/studio.mjs check-workflow` 确认 7/7 全绿，再在前端验收：
  1. `h3_image_t2i` 文生图 + `h3_image_edit` 多图编辑（确认回传 PNG 清晰且无“找不到模型”报错）；
  2. `cloud_u32_480p`（480P 快速试片）、`cloud_u32_768p`（768P U32 主力）及 `fl2va_8step`；确认成片音画同步且质感稳定；
  3. 触发一次 `relayvsr_2k`（2K 超分，或使用 `cloud_u32_1080p` 默认顺手 2K），核对 2K MP4 成品及音轨直通。

## 私有镜像与备用机冷启（约 3 分钟操作）

- [ ] 保存主实例系统盘到「我的 → 镜像」，选择私有可见，记录版本。系统盘包含 ComfyUI、节点、软链、启动器和所选模型清单。平台只打包系统盘，`/root/autodl-tmp` 上的权重和输出需单独保管。
- [ ] **【自动开机必配】** 在 AutoDL 控制台给主、备实例配置开机自启命令 `/root/start_comfyui_6006.sh >> /root/autodl-tmp/comfy-6006.log 2>&1`（或将上述固化好开机脚本的系统盘存为镜像再建 Pro 实例），确保朋友端通过 Pro API `power_on` 后零 SSH 自动在 6006 端口拉起 ComfyUI。启动器每次开机重查 `/.autodl` 与数据盘、补齐缺件，再启动对外监听 `0.0.0.0:6006` 的统一网关。
- [ ] 备用机完成一次实际关机再有卡开机，运行 `bash /root/.autodl-comfy/bake.sh --verify`，确认退出码为 0。

## 日常切换（约 1 分钟）

- [ ] 记好两台实例最后开机日期：普通容器连续关机 15 天前安排一次无卡保活开机；AutoDL.Art 应用实例连续关机释放周期为 60 天。每次验收或切换完务必确认实例已关机停表。
- [ ] 如走推荐的 **AutoDL Pro API 自动开机模式**，把 `AUTODL_TOKEN` 与主/备 `instance_uuid` 私信发给朋友（一次写入 `.env.local` 即可，支持主实例无库存自动切备实例、报错保机与空闲 20 分钟自动停表）；如临时走静态 6006 地址模式，重开后把新 6006 公网地址私发给朋友运行 `node scripts/studio.mjs set-remote --primary <地址>` 更新。

## 6006 统一入口与 32 GB 主备

- 对外仅开放 6006。网关将 ComfyUI HTTP 和 WebSocket 转到 127.0.0.1:8188。首个 Tela 任务按需启动 127.0.0.1:8765，两个后端轮流使用显存。空闲回收继续读取 6006 的 `/queue`。
- 新镜像使用 `--with-tela` 烘焙，提前准备可执行的 Tela 二进制和私有 Pika 权重来源。将网关脚本放在 bake 脚本同目录，保留启动入口 `/root/start_comfyui_6006.sh`。
- 在空闲实例上从脚本目录执行增量更新。旧镜像同时携带同版本 bake 脚本。

```bash
bash patch_cloud_assets.sh --preset tela-w4a8 --install-tela ./tela-linux.tar.gz \
  --sync-gateway ./cloud_gateway_6006.py --restart --verify-tela
```

- 主备选不同地域、同型号 32 GB GPU，使用同一镜像、驱动兼容版本、Tela 版本及模型清单。两端分别核验健康、生成和下载，再切换派单地址；切换前核对原端在途任务。
