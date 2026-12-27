# PG-008 · 阅读窗口与笔记前端排版重塑

2026-12-26 · 状态：已验证并安装至日常 Zotero（`0.3.18` 本地交付，已随 0.3.25 公开发布） · 反馈版本：0.3.17 · 交付版本：0.3.18

## 背景与目标

`0.3.17` 及此前版本已完备核心功能（任务中心、非模态确认、离线 KaTeX、逐图解读、多附件选择），但前端窗口 `src/window.xhtml` 与笔记呈现仍沿用早期功能原型样式：

- 界面配色（灰绿 `#f3f6f5` / `#12645d`）与 PaperGuide 折纸书签品牌图标（暖米纸 `#fff2d7` + 钴蓝 `#0b31f5` + 深靛 `#071981`）视觉割裂；
- 宽屏预览无最佳阅读测宽约束，字体层次单一，纸面内边距局促；
- 顶栏导航缺少当前视图激活态，底部主次操作层次不清，任务栏/确认框/队列/历史同时展开时挤压阅读主区；
- 缺少微交互、焦点环、状态动效、折叠面板美化与窄屏响应式编排。

本次改造以现代学术出版物与瑞士精密工具（Editorial Scholar Atelier）为视觉基准，全面升级 `window.xhtml` 与前端交互状态同步，不改动任何模型逻辑、缓存格式、隐私边界或 Zotero 笔记 schema v9 兼容性。

## 范围与设计决策

1. **品牌一体的色彩与瑞士网格体系（`src/window.xhtml`）**：
   - 从 [paperguide.svg](paperguide.svg) 提炼温润亚麻纸底（`#f3efe6`）、精装白纸（`#ffffff`）、羊皮纸高亮（`#fff8ea`）、深靛墨色（`#141c30` / `#081546`）与印刷级钴蓝焦色（`#1842e8`），配合克制的矿物语义色（松柏翠保存/完成、暖赭琥珀确认/警示、朱砂陶红错误/取消、鸢尾紫导引/术语）；
   - 通过共享 `--gutter: max(24px, calc((100% - var(--measure)) / 2))` 实现顶栏、状态条、任务栏、历史抽屉、主纸面与底栏的全幅垂直左右轴对齐。
2. **出版级双语排印与黄金阅读测宽**：
   - 论文主标题采用系统原生学术衬线字体栈（`"New York", "Iowan Old Style", Georgia, "Songti SC", "Noto Serif SC"`），正文与界面采用高清晰无衬线字体栈，公式、耗时与配置使用等宽字体；
   - 主阅读区与设置区居中约束最大测宽（`880px`），纸面内边距宽裕舒展（`38px 48px 50px`），统一 `tabular-nums`、`text-wrap: balance / pretty`、PDF 跳转钴蓝引用胶囊、语义徽章细边对齐、精简节标题左饰条与 `<details>` 逐图面板首行空隙消除。
3. **原创视觉记忆点与导航激活态（`src/window.xhtml`、`src/bootstrap.js`）**：
   - 预览纸面与设置卡片顶部加入折纸书签意象的深靛→钴蓝→暖米渐变细饰带与多层纸面光影；
   - 顶栏升级为胶囊分段导航，由 `bootstrap.js` 在视图切换与历史抽屉开关时同步 `aria-current="page"` 与 `aria-pressed`；
   - 底部操作栏清晰分层：左侧辅助组、钴蓝主生成 CTA、组合式刷新范围控件与右侧松柏翠落库保存 CTA（保留 `#local` 实色白底，确保离线 KaTeX 隔离检查通过）。
4. **定制控件、细腻动效与窄屏响应式**：
   - 所有 `<select>` 控件采用离线 URL 编码极简 SVG 折线箭头（严格符合 XML 规范、零外网依赖）；
   - 活跃任务徽章呼吸脉冲点、180ms 轻量入场过渡、按钮悬停微浮与按压缩放、统一 `:focus-visible` 钴蓝柔焦环、细滚动条与 `prefers-reduced-motion` 完整支持；
   - `<= 760px` 与 `<= 540px` 响应式断点优化标题、元数据单元格、逐图工具条与底部按钮重排，杜绝水平溢出与孤立掉行。

## 验收清单

- [x] **多轮可视化自审（4 轮 × 7 视图）**：基于真实 `renderNoteHTML()` 产物在 Chrome Headless 渲染并逐帧审阅宽屏预览（扉页/导引中段/图表公式与 `<details>` 展开/手写区与摘要原文）、任务中心（活跃态+非模态确认+串行队列+历史抽屉）、阅读设置（含 v4→v6 迁移条）与 640px 窄窗（含展开 PDF 列表），修复 CDATA/XML 解析、`<details>` 首行空隙、超长任务标题折行、队列裁切与孤字断行。
- [x] **离线全量测试与白名单构建**：`make build`（Node 24 全套单测 + 20 场景 `workflow-test.cjs` + 8 项 `update-manifest-test.py` + `window.xhtml` XML 解析 + 17 文件逐字节校验）全部通过，产出 `dist/PaperGuide-0.3.18-dev.xpi`，SHA-256 `4ed61579a6ba3c0b278a1d3e4a4308fdf6177204f66cc7c13d8c901531fa179f`。
- [x] **隔离 Zotero 10 真机实测（模拟传输，0 外部 API 请求）**：
  - `picker-only` 通过（`PG-006 done`：`.brand img` 64→32px、零水平溢出、7 份长文件名 PDF 列表无溢出无遮挡、多附件切换无残留）；
  - 全流程 E2E 通过（`done`：`anchors [5,7,3,[5,6],5,10,15,null]`、`editor math=4 image=900x415`、`pg002-preview-katex ok count=9 display=2 size=97x21 btnBg=rgb(255, 255, 255)`、`pg001-p1-queue-toast-history ok toasts=1 rowsBeforeClear=4 cleared=true`、`pg005-nonmodal-confirm ok httpCalls=1 winTicks=42 panelTicks=40 maxWinGap=117ms`）。
- [x] **日常 Zotero 10 安全安装与复核**：确认无活动任务后备份旧 `0.3.17` XPI、`extensions.json` 与 `addonStartup.json.lz4` 至 `.local/backup-0.3.17-pre-0.3.18/`，正常退出日常 Zotero（未干扰其他隔离实例），安装干净 `dist/PaperGuide-0.3.18-dev.xpi` 并清理启动缓存重启。核实 `extensions.json` 为 `0.3.18`、`active: true`、`appDisabled: false`、`userDisabled: false`，已安装文件与 `dist` 包 SHA-256 逐字节一致，8 份用户 `PaperGuide/*.json` 哈希零变动。未公开发布。

## 变更历史

- 2026-12-26：立项登记，完成 0.3.17 基线审计、4 轮视觉重构自审、`0.3.18` 离线/隔离真机验收及日常 Zotero 安全安装启用。
