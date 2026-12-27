# PG-009 · 生成笔记出版级排版与阅读界面奖项级重塑

2026-12-26 · 状态：已验证并安装至日常 Zotero（`0.3.19` 本地交付，已随 0.3.25 公开发布） · 反馈版本：0.3.18 · 交付版本：0.3.19

## 背景与目标

`0.3.18`（[PG-008](PG-008-editorial-ui-polish.md)）仅美化了预览窗口 `src/window.xhtml` 外壳，未改动 `src/lib/render.js` 生成并写入 Zotero 的笔记 HTML 本身。实测分析 Zotero 10 内置笔记编辑器（`omni.ja/resource/note-editor/editor.js` 与 `editor.css`）的 ProseMirror Schema 与现状双端渲染截图后，发现两类核心短板：

1. **生成笔记在 Zotero 10 笔记编辑器中的原生排版粗糙且与 ProseMirror Schema 冲突**：
   - Zotero 10 ProseMirror 会剥离 `h1`/`h2`/`h3`/`p`/`span` 上的 `padding`、`border`、`border-radius`、`margin`，仅将 `background-color` 保留为紧贴文字的文本高亮；导致旧版 `h1`（`#eef9fd`）、`h2`（`#e9e1f7`、`#66cdaa`、`#afeeee`、`#87cefa`）及类型/证据徽章在 Zotero 中退化为紧贴字边、无留白的刺眼荧光笔涂抹。
   - 扉页元信息是单列草绿斑马表（`#dbeedd` / `#f3faf4`），又把整段明黄摘要（`#fff6e4`）硬塞入表格，日期直接拼接在英文主标题前，视觉拥挤且与暗色模式冲突。
   - 重点图表、公式与逐图解读将多段核心要点全部用 `<br />` 挤在同一个 `<p>` 中，缺少层级缩进与呼吸感；全文充斥 20 余种花哨 Emoji 造成严重视觉噪音；表格首列缺少 `data-colwidth` 导致中文维度名被挤碎折行。
2. **PaperGuide 阅读窗口界面仍有明显进阶空间**：
   - 顶部叠放多层工具条压缩首屏阅读空间；宽屏两侧留白未转化为阅读导航价值，缺少悬浮阅读大纲轨道（Sticky TOC Rail）与顶部阅读进度细线。
   - 笔记纸面内部的图表/公式卡片、推荐阅读路线时间轴、词典式术语表与稿纸感手写工作区缺乏专属出版组件表现与细腻微交互。

本次改造目标：在不改变模型逻辑、提示词、缓存格式（`CACHE_VERSION = 2`）、隐私边界及 Zotero 10 schema v9 兼容性的前提下，**双端协同重塑**——让生成笔记在 Zotero 10 笔记编辑器（亮/暗模式、窄侧栏/独立窗、编辑保存后、Markdown 导出）与 PaperGuide 阅读窗口中均达到出版级与奖项级视觉体验。旧缓存通过「离线重排」0 次联网即可立即升级。

## 范围与设计决策

1. **严格基于 Zotero 10 ProseMirror 真实 Schema 重塑 `src/lib/render.js`**：
   - **纯正扉页标题与瑞士双列元数据表**：`<h1>` 仅呈纯净论文原题名（发表日期归入扉页元数据），彻底移除标题与 `<h2>` 上的 `background-color` 荧光底色；元数据表升级为 2 列瑞士键值表，左列利用 Zotero 原生 `data-colwidth="92"` 固定标签列宽并采用亮暗模式友好的半透明底色 `rgba(15,36,84,0.045)`，右列纯净自适应，直达行保留 `overflow-wrap:anywhere`。
   - **独立摘要引言卡**：将中文摘要/摘要从元数据表格中解放，改为独立 `<blockquote>`（Zotero 原生自带左竖线与优雅留白，亮暗模式皆佳，Markdown 导出干净）。
   - **去 Emoji 噪音与出版级色阶**：移除所有花哨 Emoji 标题前缀，保留原有清晰中文学术节名；`<h2>` 改用克制深邃的学术语义色配 `<hr />`；手写区（精简与完整模板）彻底淘汰 `#66cdaa` / `#afeeee` / `#87cefa` 荧光色，改用柔和石板灰斜体引导提问。
   - **终结 `<br />` 文字墙**：重点图表/公式与逐图解读改用 ProseMirror 原生支持的 `li > p + pre.math + ul` 结构化层级列表；类型与论文类型标签改用原生 `<code>`（Zotero 编辑器原生带 `border-radius:5px`、`padding:.2rem .4rem` 与自适应底色）；证据徽章改用半透明低饱和语义底色；术语表升级为双列词典表（`data-colwidth="190"`）；结构对比表首列设定 `data-colwidth="124"`；阅读路线与文献线索拆分为标题段 + 说明段；图注定位改为 `<ul>` 列表。
   - **保持全部安全与导出守卫**：完整保留 CommonMark §6.2 冒号外置与闭合标点空格守卫、XSS 全转义、原生 `<span class="math">` / `<pre class="math">` 防 `<p><pre>` 嵌套、未验证不插图、手写区零代写及旧缓存兼容。
2. **PaperGuide 阅读窗口奖项级重塑（`src/window.xhtml` + `src/bootstrap.js`）**：
   - **顶部阅读进度细线 + 动态滚动顶栏**：随 `#main` 滚动实时更新 2px 钴蓝渐变进度线，滚动后顶栏柔和浮现立体底影。
   - **宽屏悬浮阅读大纲轨道（Sticky TOC Rail）**：`>= 1120px` 时自动在纸面右侧呈现极简透明目录导航，实时高亮当前所在章节，点击平滑跳转并触发目标标题柔和聚焦脉冲；`< 1120px` 自动收起，不挤占窄屏。
   - **整合精简工作区控制条**：合并压缩顶栏下方碎片横条，释放首屏空间让论文扉页尽收眼底。
   - **出版级内部组件视觉语言**：扉页双列元数据网格、羊皮纸琥珀竖线摘要卡、带序号饰标的章节眉标、独立卡片化的重点图表/公式展板、竖线节点化的推荐阅读路线时间轴、双列词典术语表、精致展开计数的逐图 `<details>` 折叠面板与稿纸感虚线手写区。
   - **交互与可访问性**：统一微交互、焦点环与 `prefers-reduced-motion` 支持；保留 `#local` 纯白背景满足离线 KaTeX 隔离检查。

## 验收清单

- [x] **双端 3 轮可视化自审（Zotero 10 ProseMirror 亮/暗/400px 窄侧栏 + PaperGuide 预览窗宽屏顶/中/底/窄窗/设置/任务确认）**：对照 `typography / whitespace / visual_hierarchy / color / motion / micro_interaction / responsive / originality` 8 维度逐帧审阅并迭代修补，升级全站为亮暗双模式高对比中明度色阶（含半透明中性表格底色）、缩小元数据左列 `data-colwidth="76"` 适配窄侧栏、精修 `h3` 胶囊竖标与 TOC 目录对比度、修复宽屏设置页瑞士对齐与未渲染公式换行。
- [x] **全套离线回归与白名单打包**：同步更新 `tests/render-test.cjs` 与 `tests/workflow-test.cjs` 的 PG-009 排版契约断言，`make build` 全部通过（Node 24 全套单测 + 20 场景 `workflow-test.cjs` + 8 项 `update-manifest-test.py` + `window.xhtml` XML 校验 + 17 文件白名单逐字节比对），产出 `dist/PaperGuide-0.3.19-dev.xpi`，SHA-256 `645c5f18b3f30195c6630a5e203f2c73d59079630f23abd57430127c203ebb89`。
- [x] **隔离 Zotero 10 真机全流程实测（22 页期刊版 Raissi PDF，模拟传输，0 外部 API 请求）**：全流程通过（`done`：`anchors [5,7,3,[5,6],5,10,15,null]`、`calls 1`、`relayout 1 true`、`editor math=4 image=900x415`、`pg002-preview-katex ok count=9 display=2 size=97x21 btnBg=rgb(255, 255, 255)`、`pg001-p1-queue-toast-history ok toasts=1 rowsBeforeClear=4 cleared=true`、`pg005-nonmodal-confirm ok httpCalls=1 winTicks=37 panelTicks=35 maxWinGap=84ms`）。
- [x] **日常 Zotero 10 安全备份、安装与复核**：确认无活动任务后备份旧 `0.3.18` XPI、`extensions.json` 与 `addonStartup.json.lz4` 至 `.local/backup-0.3.18-pre-0.3.19/`，正常退出并安装干净 `dist/PaperGuide-0.3.19-dev.xpi` 重启。实测 `extensions.json` 为 `0.3.19`、`active: true`、`appDisabled: false`、`userDisabled: false`，已安装 XPI 与 `dist` 包 SHA-256 逐字节一致，8 份用户 `PaperGuide/*.json` 哈希零变动。未公开发布。

## 变更历史

- 2026-12-26：立项登记，完成 Zotero 10 `omni.ja` ProseMirror Schema / `editor.css` 一手核查与 0.3.18 双端现状视觉取证。
- 2026-12-26：完成 `render.js` Zotero 原生出版级排版重塑、`window.xhtml` / `bootstrap.js` 奖项级学术阅读界面升级、3 轮双端视觉自审、`0.3.19` 离线/隔离 Zotero 10 实测及日常 Zotero 安全安装验收。
