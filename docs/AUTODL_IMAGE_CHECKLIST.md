# AutoDL 基础镜像固化与主备验收

十分钟指维护者的操作时间。首次下载、GPU 推理、保存镜像和跨区分发另计。主机和备用机各留一份验收记录，填上日期、区域、镜像版本、系统盘已用量、图片和视频文件名。

## 选实例与固化（约 3 分钟）

- [ ] 选普通按量容器、官方 PyTorch + CUDA 基础镜像，核对 30 GB 系统盘和独立挂载的 50 GB 起数据盘。主备优先选两个区，例如西北 B 区和北京 B 区。4080(S) 32 GB 的预算参考为 1.68 元/小时，下单时核对实际报价和余量。[磁盘布局](https://api.autodl.com/docs/env/)
- [ ] 区分产品。AutoDL.Art 的**应用实例**基础系统盘按 0.10 元/日计费，连续关机释放周期为 60 天。下文的默认盘关机零静态费、15 天保活安排适用于普通容器，先在订单确认磁盘费用为零。脚本会拒绝向与系统盘共用设备的数据目录写权重。[Art 应用实例](https://autodl.art/docs/app/) · [普通容器保留规则](https://www.autodl.com/docs/instance_data/)
- [ ] 把 `bake_autodl_base_image.sh` 上传到主机的 `/root`，在带 GPU 的终端执行 `bash /root/bake_autodl_base_image.sh`。默认装 FL2VA 八步视频和 H3 Image INT8。按需要追加 `--with-krea2`、`--with-moss` 或 `--with-all`。锁定 ComfyUI 时追加 `--comfy-commit <完整提交SHA>`。
- [ ] 权重优先取共享库。某区缺件时，通过实例启动环境注入 `EXTRA_MODELS_BASE_URL`，其值为维护者控制的 HTTPS 下载根地址。目录依脚本清单保留 `diffusion_models/`、`text_encoders/`、`loras/` 和 `vae/`，支持直接 GET，返回真实文件及 Content-Length。也可预先把同目录结构放入 `/root/autodl-tmp/models/`。MOSS 的五个文件都需自备。确认可用容量，尤其是整区缺公共大权重时，50 GB 可能装不下。来源地址和凭据只在运行时注入。
- [ ] 核对脚本报告的“已就位”“待补”和节点列表。运行 `df -h / /root/autodl-tmp`，系统盘已用应小于 25 GB。运行 `bash /root/bake_autodl_base_image.sh --verify`，退出码应为 0。该命令只读本机 6006 的节点和模型枚举。

## 主机跑一图一视频（约 3 分钟操作）

- [ ] 在 6006 的 ComfyUI 导入 H3 Image 文生图工作流。主模型选 `minimax_h3_image_pruned_int8_convrot.safetensors`，文本编码器选 `qwen3vl_32b_minimax_h3_int8_convrot.safetensors`，VAE 选 `minimax_h3_image_vae_fp16.safetensors`。某些模板预选 W4A8 和 NVFP4，提交前切到上述实际文件。生成一张图并打开，确认内容和尺寸。
- [ ] 提交 FL2VA 八步图生视频，上传首帧，选短片段。观察 `/root/autodl-tmp/comfy-6006.log`，启动有 `policy=bypass`，含 Sage 补丁的图在提交后应出现 `H3 SageAttention bypass` 和节点编号。播放成片，核对首帧、动作、时长和音轨。将两份成品备份到实例之外。
- [ ] 如果本次启用了 Krea2 或 MOSS，用对应基础文生图模板各跑一张。模型枚举只证明服务看得到文件。

## 私有镜像与备用机冷启（约 3 分钟操作）

- [ ] 保存主实例系统盘到「我的 → 镜像」，选择私有可见，记录版本。系统盘包含 ComfyUI、节点、软链、启动器和所选模型清单。平台只打包系统盘，`/root/autodl-tmp` 上的权重和输出需单独保管。
- [ ] 在另一区核对该私有镜像可用，必要时先用平台的镜像跨区分发功能。用这份镜像建备用机，保留空数据盘。给主、备实例分别设置开机命令 `/root/start_comfyui_6006.sh >> /root/autodl-tmp/comfy-6006.log 2>&1`。如需补拉，给启动环境注入同一下载根地址。启动器每次开机重查共享盘和数据盘、补齐缺件，再直连监听 `0.0.0.0:6006`。可追加 `--fast-disk`，脚本按本机 ComfyUI 帮助决定是否传入。
- [ ] 备用机完成一次实际关机再有卡开机。确认无需登录执行命令，运行 `bash /root/.autodl-comfy/bake.sh --verify`，复跑同一图和视频并打开成品。记录冷启耗时和缺件数。若该实例入口没有开机命令，需先配置平台支持的开机任务并复测；手动运行启动器只能验证补链和服务启动。

## 日常切换（约 1 分钟）

- [ ] 普通容器默认盘且无扩容、额外存储费时，关机静态费为零。两台分别记最后开机日期，每 14 天无卡开机一次，确认开机成功再关机，避免连续关机满 15 天自动释放。无卡模式参考价 0.1 元/小时，只做保活，生成验收使用有卡模式。[无卡模式](https://api.autodl.com/docs/save_money/) · [释放规则](https://www.autodl.com/docs/instance_data/)
- [ ] 每次重新开机、迁移或切备用机后，从控制台复制当前 6006 公网地址并测试。地址可能变化，由维护者微信私发给朋友 Agent，更新其 `.env.local` 中的 `REMOTE_COMFY_PRIMARY_URL` 或 `REMOTE_COMFY_BACKUP_URL`，重启调用端后再发一条任务。
