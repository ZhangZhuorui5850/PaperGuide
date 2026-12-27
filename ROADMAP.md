# 阶段目标与验收清单

[PG-011 PDF 第 N 页链接轻弹窗预览](docs/PG-011-pdf-page-preview-popup.md) · 0.3.24 已升级为方案 3「可拖动 & 钉住浮泡」（无黑遮罩、锚定链接带小尖角弹出、右侧窄栏自动向左伸出、支持顶栏拖拽移动/右下角调大小/📌 钉住边看边写且点新链接原地无缝切换、图优先局部高清裁图秒切整页、公式/表/阅读路线直出整页、全程 `annotationMode: 0` 且普通笔记零误伤），离线回归、隔离 Zotero 10 + Better Notes `3.3.6` 真机实测与 2x 截屏全部通过并安全安装启用至日常 Zotero（本地交付，未公开发布）。

[PG-010 Zotero 笔记编辑器原生样式增强与纯 HTML 修复（A+B）](docs/PG-010-zotero-note-editor-redesign.md) · 0.3.22 已完成全入口复用编辑器挂载修复及 Better Notes 徽章对齐、扉页标签瑞士对齐、消弯钩与微交互像素级精修，真机并存截屏与隔离 E2E 全部通过并安全安装启用至日常 Zotero（本地交付，未公开发布）。

[PG-009 生成笔记出版级排版与阅读界面重塑](docs/PG-009-note-typography-and-ui-redesign.md) · 0.3.19 已升级并由 PG-010 修复 Zotero 10 表格 50/50 均分及补齐编辑器原生样式增强。

[PG-008 前端排版重塑](docs/PG-008-editorial-ui-polish.md) · 0.3.18 已完成阅读窗口初版重塑并由 PG-009 进一步升级。

[PG-007 项目图标](docs/PG-007-icon.md) · 0.3.5 已安装并启用，日常 Zotero 的条目右键菜单图标与子菜单已实测。

[PG-006 正文 PDF 选择器](docs/PG-006-pdf-picker.md) · 0.3.3 隔离测试通过，日常 Zotero 已加载并启用，日常菜单待目视复核。

[PG-004 导读优化](docs/PG-004-note-quality-and-math-polish.md) · main 已发布 [v0.3.17](https://github.com/ZhangZhuorui5850/PaperGuide/releases/tag/v0.3.17)（汇总 0.3.7–0.3.17 精选导读、逐图解读、高清裁图、图注召回、核验去误杀与思考模式截断保护）。跨页断词核验源码已修复，未发版。[12 篇独立论文复验](docs/PG-004-note-quality-and-math-polish.md#独立论文复验2026-12-26)完成，组合方案、增量正号兼容和同页图号限制已在 main 实施并完成[跨领域验证](docs/PG-004-note-quality-and-math-polish.md#跨领域逐图验收2026-12-26)，未发布。已与 PG-008 至 PG-011 完成[合并验收](https://github.com/ZhangZhuorui5850/PaperGuide/pull/1)，整合版 0.3.25 已在日常 Zotero 安装并验证，逐图专项仍暂停。

日常安装版 `0.3.25`，当前公开发布版本 `0.3.17`。阶段 1–4、[PG-001](docs/PG-001-task-center.md)、[PG-002](docs/PG-002-math-rendering.md)、[PG-004](docs/PG-004-note-quality-and-math-polish.md) 与 [PG-005](docs/PG-005-nonmodal-confirm-freeze.md) 全部功能、修复、离线回归测试与 Zotero 10 隔离库真机实测均已完成并交付。完成项附测试证据并同步更新 [CHANGELOG](CHANGELOG.md)。

## 任务管理、公式渲染与稳定性 · 0.2.1 / 0.3.0 / 0.3.1 / 0.3.2（已完成）

- [x] [PG-001 任务中心与关窗恢复（P0 单任务）](docs/PG-001-task-center.md) · 菜单实时状态与空闲提示、按页/请求等待诚实进度、关窗三选一（后台继续/返回/取消任务）、退出 Zotero 分离、`cancellerReceiver` 中止与迟到响应隔离、关闭缓存会话找回、异常退出重启识别中断与可复用批次。已于 `0.2.1` 交付。
- [x] [PG-001 任务管理进阶（P1 队列、通知与本地历史）](docs/PG-001-task-center.md) · 多论文串行队列（防重、移除/清空、不覆盖未保存结果、绝不静默扣费）、Zotero 10 原生 `ProgressWindow` 后台完成通知、可关闭/可清除的脱敏本地历史 `history.json`（默认 30 条 / 30 天）。已于 `0.3.0` 交付。
- [x] [PG-002 标准数学公式渲染（预览窗口与笔记一致）](docs/PG-002-math-rendering.md) · 预览窗口离线复用 Zotero 10 内置 KaTeX 0.16.22 与字体、扩大行内/块级公式原生 KaTeX 节点覆盖并支持 `\(...\)`/`\[...\]`、优化提示词公式规范、旧缓存离线重排 0 请求生效。已于 `0.3.0` 交付。
- [x] [PG-004 导读内容深度、公式排版与导出体验优化](docs/PG-004-note-quality-and-math-polish.md) · 根治 Markdown 导出 `&#x` 实体、`$MSE_u$` 自动正体化与科学计数法美化、`%` 与徽章空格、`〔作者主张〕` 柔和徽章、防路线去重半截句、强制 `visuals` 含核心公式与 `formula` 独立块级展示、跨区块单主责去重、v3 提示词动态无损迁移、独立 `<h2>` 摘要原文与默认精简手写区。已于 `0.3.1` 交付。
- [x] [PG-005 修复等待发送确认时原生模态弹窗冻结与窗口锁死](docs/PG-005-nonmodal-confirm-freeze.md) · 移除发送前同步模态 `Services.prompt.confirm`，改为预览窗内嵌异步非模态确认面板 `#confirmBox` + 遮挡/后台提醒 + 菜单明确显示「待确认发送」+ 消除 `documentOf` 未加载旧 PDF 标签抢切 + 全局弹窗防重入锁。已于 `0.3.2` 修复并安装启用（19 场景离线回归 + 隔离 Zotero 10 零冻结真机实测通过）。

## 阶段 0 · 已完成的能力

- [x] 备份模板、试验不同交互路径、明确两种笔记需求，建立独立插件。
- [x] 在隔离库用模拟响应写入论文与综述笔记，在日常库用真实模型生成 Raissi 论文子笔记。
- [x] 保留源码快照、原始安装包和实验材料，建立本地版本库、离线测试与打包流程。

## 阶段 1 · P0 · 0.1.2 公式与定位（代码与离线测试已完成）

目标是点击重要证据能到对应页，对不确定内容保持诚实。

- [x] 先给测试集增加失败用例（[anchors-test.cjs](tests/anchors-test.cjs)、[verify.cjs](tests/verify.cjs)）。覆盖单号 (3)、区间 (3)–(4)、跨页 (7)–(10)、非连续编号、附录编号、重复编号、正文引用与图表前缀碰撞。
- [x] 在 [anchors.js](src/lib/anchors.js) 解析组合编号，对每个编号独立取证。跨页列出多个目标，找不到或不唯一时保留“待核对”。在展示页脚区分原文页码匹配与内容正确性。
- [x] 在 [math.js](src/lib/math.js) 与 [render.js](src/lib/render.js) 实现安全上下标、Zotero 10 原生数学节点（`<span class="math">` / `<pre class="math">` + `data-schema-version="9"`）及复杂表达式失败可读文本兜底，不渲染模型 HTML。（已离线核验 Zotero 10 编辑器 schema；真实 GUI 重开编辑/复制待手工复核）
- [x] 支持离线重排；旧缓存缺原始短引时明确提示缺失，不凭空补证据（见 `workflow-test.cjs` 场景 3）。

**验收状态**　离线自动化已验证 Raissi 式 (3)、(4) 回到第 3 页，式 (7)、(10) 分别到第 5、6 页，换 PDF、重复匹配与缺证据均不生成错误链接；真实 Zotero 10 隔离库 GUI 编辑验证待按 [DEVELOPMENT.md](docs/DEVELOPMENT.md) 运行 `testprofile.py` 复核。

## 阶段 2 · P0/P1 · 0.1.3 教学质量与翻译（代码与离线测试已完成，待实测复核）

目标是读者能讲清研究问题、机制和实验边界。先用同一输入对照调整前后输出，再判断是否需要更换模型。

- [x] 在 [prompts.js](src/lib/prompts.js) 与 [render.js](src/lib/render.js) 按研究问题 → 直观机制 → 贡献及原因 → 必要知识 → 阅读顺序 → 证据 → 局限 → 开放问题组织导读，按信息价值分配长度。
- [x] 强化关键公式（变量、作用、适用条件及关系）与代表性图表（读图方式、对照条件、具体数据、支持结论及缺失明示）结构化提示词与解析（[parse.js](src/lib/parse.js)）。
- [x] 在提示词中要求联合正文与附录检查反例、区分 `[作者主张]` / `[实验观测]` / `[AI 推断]`，避免仅凭图注宣称视觉推理。
- [x] 重写翻译提示词与多段摘要渲染，强调中文学术分句分段、保留精度与限定词、首次双语术语、译文不夹入解读。
- [x] 论文与综述共用公共规则并分别强化方法证据与分类/可核实代表作；在设置页提供 v2 提示词无损迁移引导条（保留已有服务与开关）。

**验收状态**　提示词、迁移与结构化解析已由 [prompts-parse-test.cjs](tests/prompts-parse-test.cjs) 18 项单测验证；使用真实付费 API 对照 [基准](docs/RAISSI.md) 及真实综述的人工复核需单独授权后执行，当前保持开放。

## 阶段 3 · P1 · 0.1.4 阅读体验（代码与离线测试已完成）

- [x] 保留双语题名、三级标题、绿色元数据、黄色摘要、紫色术语和原文摘要；定位前置，局限移至证据后，技术信息移至导读末尾。
- [x] 路线区与图表区职责分离并在 [parse.js](src/lib/parse.js) 自动去重；支持安全 `**加粗**`、中英文空格与上下标；优化窄栏英文断行，精简手写区连续空段。
- [x] 支持按论文结构（理论、数值计算、机器学习、实验实证、综述、跨学科）动态渲染分类表、流程或清单并跳过无关空模块。

**验收状态**　[render-test.cjs](tests/render-test.cjs) 已覆盖版块顺序、动态结构、去重、无空标题、手写区零代写及防 XSS；窄侧栏与独立窗口视觉微调待安装开发包后在 Zotero GUI 中实看。

## 阶段 4 · P2 · 复用、成本与可靠性（代码与离线测试已完成）

- [x] 提供显式「离线重排」入口（按钮与菜单），断网可用、0 请求计费，与普通生成的自动缓存命中区分。
- [x] 实现可选关键原图/公式裁切（`嵌入关键原图` 开关，上限 4 张，`annotationMode: 0` 排除私人标注），保存时通过 Zotero 10 原生 `importEmbeddedImage` 写入 `data-attachment-key` 附件并支持失败降级。
- [x] 支持分模块刷新（`仅重译题摘` / `仅重析图表公式` / `仅重写导读`），发送前明示读取范围、复用项与调用次数，失败不覆盖已有结果。
- [x] 在 [workflow-test.cjs](tests/workflow-test.cjs) 补齐扫描件稀疏页、40 页长文分批中断续传、缓存失效/换 PDF、空摘要、旧缓存升级与 `CACHE_VERSION = 2` 向后兼容的自动断言（含命中次数、网络调用数、子笔记数量断言）。

**验收状态**　9 大端到端工作流场景全部通过自动断言；真实 Zotero 同步与跨平台换机验证留待后续实测。

## 阶段 5 · P3 · 方案评估与公开分发准备（[PG-003](docs/PG-003-provider-and-distribution.md)）

- [x] 完成多接入路径（官方直连 API / 订阅桥接 / 本机模型 / 自建服务器）的决策矩阵与真实 API 质量复核检查表（[PG-003](docs/PG-003-provider-and-distribution.md)）；实测跨模型对比待单独授权样本与预算后再执行。
- [x] 完成公开分发基础准备：[MIT 开源协议](LICENSE)、[隐私说明](PRIVACY.md)、[更新清单模板](docs/updates.json.example)、Zotero 10 兼容边界盘点与全新空白 Profile 干净安装真实发布包验证（`0.3.0` 激活无报错）；仓库已公开。
- [x] [v0.3.5](https://github.com/ZhangZhuorui5850/PaperGuide/releases/tag/v0.3.5) 已公开发布并回下载校验。
- [x] [PG-003 原生自动更新（0.3.6）](docs/PG-003-provider-and-distribution.md) · Release 与 Pages 已上线，日常 Zotero 已启用，升级后菜单待复核。

只在有证据说明新能力改善阅读工作流时推进。当前不引入聊天主界面、强制用户画像或必需的远端服务。
