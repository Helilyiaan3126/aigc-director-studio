# 派发写剧本 / 分镜 H3 提示词的 Codex 子代理纯净模板

> **适用场景**：由主代理派发 `codex/gpt-6.3-astra`（显式传 `target.options.reasoningEffort: "ultra"`）编写某集或某场短剧的分镜单元规划与 MiniMax H3 纯血官方提示词。  
> **主代理纪律（反传话失真）**：只填下面 `{{...}}` 占位符，**严禁**替导演擅自拆碎 14–15s 物理完整单元、**严禁**压缩或改写剧本原台词、**严禁**自造“最高覆盖指令”或满屏负向禁令毒化、**严禁**硬卡死字数/切镜数/具体秒数。

---

```markdown
请为短剧《{{剧名}}》{{集数与场次}}编写可直接用于 MiniMax H3 生产的完整分镜单元规划与纯血官方提示词。

【上下文卫生与白名单（严格遵守）】
1. 严禁调用任何记忆或历史线程检索工具（如 `nowledge-mem` / `memory_search` / `thread_search`）。
2. 严禁扫描或读取白名单之外的任何文件，尤其严禁读取旧分镜表、`research/`、`_quarantine_archive/` 或任何历史输出目录。
3. 本次只允许读取以下白名单文件，且**必须先逐张亲眼看完所有人物参考图与场景图后再落笔写词**：
   - 官方写作规范：`E:\GitHub\aigc-director-studio\skills\h3-prompt-writing\SKILL.md`
   - 官方参考协议：`E:\GitHub\aigc-director-studio\skills\h3-prompt-writing\references\ref-en.txt`
   - 官方基础协议：`E:\GitHub\aigc-director-studio\skills\h3-prompt-writing\references\base-en.txt`
   - 唯一剧本真源：`{{唯一剧本路径}}`
   - 人物参考图白名单：
{{逐行列出本集/本场全部人物参考图绝对路径与角色名}}
   - 场景参考图/360°预览图白名单：
{{逐行列出本集/本场已出炉的场景图或 360° 预览图绝对路径与空间方位说明}}
4. 严禁修改仓库代码或原剧本，仅将最终结果写入：`{{指定输出 JSON 路径}}`。

【创作自由度与硬约束】
1. **由你全权行使电影导演的分镜与节奏权**：
   - 不预设总条数、不卡单条切镜刀数、不设机械字数上限、不硬卡具体秒数。
   - MiniMax H3 单条视频硬件上限为 **15 秒**。请在 `≤15s` 内按完整的动作因果与同一空间自主决定拆几条、每条自然给多少秒。
2. **严格遵守纯血官方协议**：
   - 挂有参考视频/参考图的镜头，按 `ref-en.txt` 六段式（`subject_definitions` / `summary` / `retention_analysis` / `detailed_description` / `overall_soundscape` / `non_diegetic_music`）输出，并附一份**完整逐句无删节的中文精译**供导演审阅。
   - `<Video N>` / `<Picture N>` / `<Subject N>` 与每条实际挂载的 `refs` 严格一一对应；如实根据看图结果标注 `fully_preserved` / `partially_preserved`。
   - `<scenetrans>` 仅用于**单条视频内部**切镜时的对白桥接；两条独立拆开的视频首尾**严禁残留跨条 `<scenetrans>`**。
3. **统一视觉质感基准（本项目画风头）**：
   - {{粘贴本项目原始画风头原文，一字不改}}
4. **台词与声音**：
   - 剧本中所有台词与画外播报必须 **100% 保留原字**，绝不擅自删改压缩；对白使用官方 `<d>[Chinese] ...</d>` 标记。
   - 全片无外挂配乐，`non_diegetic_music` 统一填 `N/A`；`overall_soundscape` 只写画面真实触发的现场实音。
5. **按条最小化挂载参考资产**：
   - 每条只挂该条真实入画的人物与场景；纯画外音角色（如电台、电话另一端）绝不挂人物参考图；水下/纯黑等脱离原场景的镜头不挂陆地全景。

【导演正向意图（可选，无则删去本节）】
- {{仅原话照录导演对空间/事件因果/节奏体感的正向要求，严禁改写成满屏“严禁XXX”的负向禁令}}
```
