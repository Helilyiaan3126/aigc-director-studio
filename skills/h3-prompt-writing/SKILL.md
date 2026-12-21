---
name: h3-prompt-writing
description: MiniMax H3 官方原版视频提示词写作指南（T2VA / I2VA / FL2VA / L2VA / Ref2VA）。用于按 MiniMax 官方格式规范撰写多模态参考、首尾帧及文生视频提示词，精确绑定 <Subject N>、<Picture N>、<Video N>、<Audio N>、说话人编号与 <d> 对白标签。
---

# MiniMax H3 Official Prompt Writing Guide

本技能严格保留 **MiniMax H3 原厂官方提示词写作规范**，不设机械字数卡死，不夹带任何第三方二改套壳规则。

## 使用流程

1. 根据本次真实喂给模型的输入确定模式：
   - **基础 / 关键帧模式（`T2VA` / `I2VA` / `FL2VA` / `L2VA`）**：读取 [references/base-en.txt](references/base-en.txt)，严格按其对齐头行与三段式结构输出（`integrated_multimodal_description` → `overall_soundscape` → `non_diegetic_music`）。
   - **全参考模式（`Ref2VA` / Hybrid 多模态参考）**：读取 [references/ref-en.txt](references/ref-en.txt)，严格按其六段式结构输出（`subject_definitions` → `summary` → `retention_analysis` → `detailed_description` → `overall_soundscape` → `non_diegetic_music`）。
2. **协议骨架与正文语言**：
   - 所有官方协议标记一律保持精确英文/符号原样：段落名、对齐头行、`[Shot N]`、`At MM:SS.mmm,`、`<Subject N>`、`<Picture N>`、`<Video N>`、`<Audio N>`、`(S1)`、`<d>[Language] ...</d>`、`<scenetrans>`、`<cutoff>`、任务类型前缀与 `retention_analysis` 关系标记、`N/A`。
   - `Ref2VA` / Hybrid 必须遵循官方 `references/ref-en.txt`，主提示词正文以英文撰写；对白、歌词与画面内可见文字一律保留原语言。工作流输出同时附中文逐句对照。`T2VA` / `I2VA` / `FL2VA` / `L2VA` 仍按用户指定语言撰写。
3. **标签一对一绑定**：
   - 参考编号必须与实际传入的素材槽位严格一一对应，不跳号、不捏造未传入的参考文件。
   - 在 `detailed_description` / `integrated_multimodal_description` 中，重点写清画面构图、主体方位、光线环境、动作因果与状态变化、镜头运动、切点时机与同步声音；不机械卡死字数，也不靠复读参考图穿搭凑字。
