# PG-010 · Zotero 笔记编辑器原生样式增强与纯 HTML 排版修复（A+B）

2026-12-26 · 状态：已验证并安装至日常 Zotero（`0.3.22` 本地交付，已随 0.3.25 公开发布） · 反馈版本：0.3.19 / 0.3.20 / 0.3.21 · 交付版本：0.3.22

## 背景与根因证据

用户实机打开 `0.3.19` 保存进 Zotero 10 的子笔记截图反馈排版退化（反而不如旧版）。实地复核 Zotero 10（Firefox ESR `140.17.0`）内置 `omni.ja/resource/note-editor/editor.js`、`editor.css` 与 `chrome/content/zotero/elements/noteEditor.js` 源码，查明三项根因：

1. **Zotero 10 `TableView` 不读取 `data-colwidth` 渲染列宽**：`editor.js` 虽然在 schema 中保留 `colwidth`，但未启用 `columnResizing` 插件往 `<colgroup>` 写入宽度，导致 `0.3.19` 的 2 列元数据表与 2 列术语表被 `.tableWrapper table { width: 100% }` 强行 50% / 50% 均分，左列标签白白占去半张屏幕。
2. **Zotero 默认 `editor.css` 强压字阶与间距**：
   - `h1` 仅 `1.2em`、`h2` 仅 `1.1em`、`h3` 仅 `1.0em`（与正文同大）；
   - 全局写死 `h1,h2,h3,h4,h5,h6,p { padding-left: 0 !important; padding-right: 0 !important }`；
   - `.primary-editor ol li > p { margin: 0 }` 使列表条目零间距紧贴；
   - 块级公式运行时由 `<math-display>` NodeView 渲染而非 `<pre class="math">`；
   - 表格固定 `border: 1px solid #ccc` 与 `word-break: break-all`。
3. **嵌套空心圆点 `<ul>` 在零间距下视觉更拥挤**：移除全部标题锚点后，裸 HTML 在 Zotero 编辑器中退化为惨白扁平的草稿形态。

## 方案 A + B 设计决策

1. **方案 A · 顺应 Zotero 10 原生极限的纯 HTML 精修（`src/lib/render.js`，离线/导出/iPad/关闭美化皆有效）**：
   - 扉页元信息表与关键术语表回归**满宽单列卡片表格**（交替半透明暖雾/紫雾底色），彻底消灭 50/50 均分空白；多列结构对比表保留多列。
   - 独立 `<blockquote>` 摘要引言卡保留在扉页正下方；大节 `<h2>` 采用统一克制的印刷节标 `§ `（`§ AI 阅读导引`、`§ 研究核心`、`§ 研究内容`、`§ 个人总结`、`§ 摘要原文`）恢复清晰章节锚点。
   - 重点图表/公式与逐图解读彻底移除杂乱的嵌套空心圆点 `<ul>`，改为每个 `<li>` 内清晰利落的独立 `<p>` 段落。
2. **方案 B · 可开关的 Zotero 10 笔记编辑器出版级样式增强（`src/lib/render.js` 导出 `NOTE_EDITOR_CSS` + `src/bootstrap.js` + `src/lib/prompts.js`）**：
   - 新增向下兼容开关 `笔记界面美化=开启`（默认开启，旧 `settings.json` 无损自动生效，可随时在设置页切换并热更新所有已打开笔记，无需重启；插件停用/关闭时干净移除，绝不修改数据库中的笔记 HTML，不污染光标或撤销栈）。
   - 通过 `document-element-inserted` 监听与 `Zotero.Notes._editorInstances` 扫描挂载到所有 Zotero 10 `resource://zotero/note-editor/editor.html`（主窗右侧栏、独立笔记窗、PDF 阅读器侧栏，跳过离屏 KaTeX 渲染器 iframe）；仅读取 `.primary-editor` 识别 PaperGuide 笔记并在外层 `html[data-pg-note="1"]` 打标，**普通用户笔记零误伤**。
   - 注入完整支持亮色/深色（`prefers-color-scheme: dark`）与窄侧栏（`<= 480px`）的出版级主题：折纸书签渐变发丝顶饰带 + 学术衬线主标题 + 去 `#ccc` 灰框圆角扉页卡片（修复 `word-break: normal` 防英文单词碎折 + 消除 ProseMirror 单元格背景双层叠色）+ 暖羊皮纸左琥珀竖线摘要卡 + 舒展左留白（`!important` 覆盖 Zotero 零缩进锁）的语义色 `h2`/`h3` 阶梯 + 独立展板卡片化的 `ol > li` + 温润纸面 `<math-display>` KaTeX 公式舞台 + 钴蓝 PDF 跳转胶囊 + 虚线稿纸感手写工作区。

## 验收清单

- [x] **真实 Zotero 10 笔记编辑器 2 轮真机截屏自审（2x Retina `drawWindow`）**：直接启动隔离 Zotero 10 渲染真实保存的子笔记（含 32 处真实 KaTeX 公式）并截取宽屏顶/中/底、430px 窄侧栏及热切换关闭美化后的纯 HTML 兜底态；第 1 轮真机截图抓出并根治了 Zotero `padding-left:0!important` 贴边、`<math-display>` 运行时容器、单元格继承背景双层叠色 3 项真实渲染问题；实测普通用户手写笔记 `data-pg-note=null`（零误伤）、关闭美化即时还原（`tag=null style=false`）。
- [x] **离线全套回归与白名单打包**：更新 `tests/render-test.cjs` 与 `tests/workflow-test.cjs`，`make build` 全绿通过，产出 `dist/PaperGuide-0.3.20-dev.xpi`，SHA-256 `7b5a73f931a6f999d036f5f00d6b94a485419c8895124a31fcdd4e4cb6607168`（保持 17 文件白名单不变）。
- [x] **隔离 Zotero 10 全流程 E2E 回归（22 页期刊版 Raissi PDF，模拟传输，0 外部 API 请求）**：全流程通过 `done`（`anchors [5,7,3,[5,6],5,10,15,null]`、`editor math=4 image=900x415`、`pg002-preview-katex ok count=9 display=2 size=97x21 btnBg=rgb(255, 255, 255)`、`pg005-nonmodal-confirm ok httpCalls=1`）。
- [x] **日常 Zotero 10 安全备份、安装与复核**：备份 `0.3.19` 至 `.local/backup-0.3.19-pre-0.3.20/`，正常退出并安装干净 `dist/PaperGuide-0.3.20-dev.xpi` 重启，核实 `0.3.20`、`active: true`、`appDisabled: false`、`userDisabled: false`，已安装 XPI SHA-256 逐字节一致，8 份日常 `PaperGuide/*.json` 哈希零变动。未公开发布。

## 变更历史

- 2026-12-26：基于用户真实 Zotero 10 截图反馈立项，完成方案 A+B 实现、2 轮真机 Zotero 10 笔记编辑器截屏自审、`0.3.20` 离线/隔离真机回归及日常 Zotero 安全安装验收。
- 2026-12-26（`0.3.21` 修复）：针对用户日常库主窗口右侧栏与 Better Notes 复用 `<note-editor>` iframe 导致 `0.3.20` 错过 `document-element-inserted` 的漏挂问题，新增 `Zotero.Notes.registerEditorInstance` 链式钩子（停用时无损还原）与 `Services.wm` 全窗口现有 `<note-editor>` 扫描；在与 Better Notes `3.3.6` 并存的隔离 Zotero 10 中实测主窗右侧栏选中/切换普通笔记/切回 PaperGuide 笔记均准确生效（`RIGHT_PANE_PG tag=1` / `RIGHT_PANE_PLAIN tag=null` / `RIGHT_PANE_BACK_PG tag=1`），`dist/PaperGuide-0.3.21-dev.xpi`（SHA-256 `749f58ae0909eff93e693dd41a14bf99cb73efc0a7855ea80498e2a2e4bbc428`）全套回归与隔离 E2E 通过并安装启用至日常 Zotero。
- 2026-12-26（`0.3.22` 像素级精修）：基于用户日常 Zotero 10 + Better Notes 真机截图完成终轮 6 项细节打磨——`h2`/`h3` 外移 Better Notes `[H2]`/`[H3]` 徽章（`translateX(-18px/-14px)`）使其与 `[H1]` 垂直对齐零压线、扉页标签 `min-width: 4.5em` 实现全行瑞士左对齐、`h2` 与摘要 `blockquote` 收紧左侧圆角（`3px 9px/10px`）消除左边框弯钩畸变、`h3` 改用文字高度居中 `3px × 14px` 胶囊竖标不再穿透底线、展板卡片增钴蓝 `::marker` 序号与悬停微交互（尊重 `prefers-reduced-motion`）；真机 Better Notes 并存 2x 截图与隔离 E2E 全绿通过，`dist/PaperGuide-0.3.22-dev.xpi`（SHA-256 `bbcaa3dd135826a3a720b675e6f0fe5c8cbb6845c037dff19f604018ed442f16`）已备份并安装启用至日常 Zotero。
