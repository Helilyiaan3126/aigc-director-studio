# 派发写剧本 / 分镜的 Codex 子代理死硬契约

本模板不允许主代理手工填空或追加规则。先用 `node scripts/storyboard-dispatch.mjs init --out storyboard_brief.json --model minimax-h3` 创建 Brief，按 `contracts/storyboard/storyboard-brief.schema.json` 填写并用 `check-brief` 校验。

现役标准推荐使用编译式两步链路：先运行 `render-director <brief.json> --sheet-out director_sheet.json`，再运行 `verify-director`；随后运行 `render-compile <brief.json> <director_sheet.json> --plan-out storyboard_plan.json`，最后运行 `verify-plan <brief.json> storyboard_plan.json --sheet director_sheet.json --resolve-out resolved.json`。默认挂载 `contracts/storyboard/directing-guides/director-seed.md`，它负责影视技巧与 AIGC 可拍性的正向决策。极简单场仍支持单步 `render-dispatch` → `verify-plan`。

派发模型固定为 `codex/gpt-6.3-astra`，`target.options.reasoningEffort` 固定为 `ultra`。Pass 1 子代理只能读取固定模板列出的 Brief、`brief.directing_guide`、Brief 的 `script.path`、每个资产的 `inspect_image` 和 `contracts/storyboard/director-sheet.schema.json`，禁止读取记忆、历史线程、隔离区或其他文件。必须逐张看完全部 `inspect_image` 后，只写冷硬结构化 `director_sheet.json`，不得写 H3 六段英文正文。

Pass 2 是净室协议编译器，只能读取官方模型规范、Brief、已通过校验的 `director_sheet.json`、资产 `inspect_image` 和 `contracts/storyboard/storyboard-plan.schema.json`。它必须完整保留决策单的单元、引用、对白和逐镜物理切点，尊重 `style_env_override`，严禁擅自新增人物、事件、转折或二次润色扩写。

所有最终结果必须严格符合相应 Schema。校验不通过不得交给画布或视频生成脚本。主代理不得改写正文、补加 Brief 未声明的审美或技术限制，也不得启动视频生成。

固定口令来源为 `contracts/storyboard/dispatch-director.template.txt`、`contracts/storyboard/dispatch-compile.template.txt` 与单步 `contracts/storyboard/dispatch-prompt.template.txt`。模板占位符由脚本自动填充，不得另起自由填空任务书。
