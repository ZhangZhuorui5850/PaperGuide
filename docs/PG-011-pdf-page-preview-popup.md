# PG-011 · PDF 第 N 页链接轻弹窗预览

**已验证并安装至日常 Zotero（0.3.24 本地交付 · 方案 3 可拖动钉住浮泡，已随 0.3.25 公开发布）** · 2026-12-26 登记 · 反馈版本 0.3.22 / 0.3.23 · 交付版本 0.3.24 · [返回路线图](../ROADMAP.md)

读者在 PaperGuide 预览窗或 Zotero 10 笔记编辑器中阅读导读时，点击 `PDF 第 N 页` 会直接跳转至 Zotero PDF 标签页，打断连续阅读节奏。本需求通过本地按需渲染提供轻弹窗预览，让用户就地查看原图或原页上下文，需要深读时再一键跳转到原 PDF。

## 场景与目标

- **高频场景**：阅读重点图表、核心公式、逐图解读或阅读路线章节时，想快速瞄一眼论文里的原始图件、表格数据、公式推导前后文或章节布局，看完即关，不切走当前笔记窗口。
- **核心目标**：0 外部 API 成本、0 笔记 HTML 改动（历史 PaperGuide 笔记直接受益）、不暴露私人批注、不干扰普通用户笔记与 Better Notes 并存体验。

## 范围与非目标

### 在范围内
- **双端覆盖**：PaperGuide 预览窗口（[window.xhtml](../src/window.xhtml)）及 Zotero 10 笔记编辑器（复用 [PG-010](PG-010-zotero-note-editor-redesign.md) 挂载机制识别的 `html[data-pg-note="1"]`，涵盖主窗右侧栏、独立笔记窗、PDF 侧栏与 Better Notes 共存环境）。
- **全锚点覆盖**：笔记中所有 `PDF 第 N 页`（`zotero://open-pdf/...`）链接均支持预览，包括重点图表（图/表）、核心公式、逐图解读与推荐阅读路线章节。
- **本地离屏渲染与缓存**：复用 [bootstrap.js](../src/bootstrap.js) 既有 PDF.js 管线（`documentOf` / `figureBox` / `highResFigure`），强制 `annotationMode: 0`（排除私人批注），配合内存 LRU 缓存避免重复渲染卡顿。
- **向下兼容与干净卸载**：兼容旧 `settings.json` 与所有历史已保存子笔记；插件停用/关闭时彻底移除事件监听与弹窗节点，不改写数据库笔记内容、不污染编辑器撤销栈。

### 非目标
- 不修改保存进 Zotero 数据库的笔记 HTML 结构（保持 schema v9 兼容）。
- 不对公式、表格或阅读路线章节做脆弱的自动局部裁剪。
- 不在弹窗内提供 PDF 批注、划线或全文检索（深度阅读仍交由原 PDF 阅读器）。

## 已确认设计决策与取舍

| 决策项 | 已确认方案 | 否决/替代方案与取舍理由 |
| --- | --- | --- |
| 跳转路径 | 点击先开轻弹窗预览；弹窗内提供「在 PDF 中打开第 N 页」按钮，支持缩放、`Esc`/遮罩关闭。 | 否决“仅看图不能跳 PDF”：保留一键直达原页，兼顾速览与精读。 |
| 覆盖范围 | 全部 `PDF 第 N 页` 统一走弹窗：图类（`Fig.`）优先局部高清裁图并可一键切换「看整页」；公式、表、阅读路线章节直接展示高清整页。 | 否决“公式跳过预览直接跳 PDF”：虽笔记已有 KaTeX 公式，但整页弹窗可 1 秒核对 AI 转写符号/省略区间（如 `式 (3)–(4)`、`式 (7)–(10)`）、查看推导前后文与符号定义、兜底历史无公式块笔记，且复用整页渲染零额外复杂度，保持全篇一致的点击预期。 |
| 触发交互（方案 A） | 在 PaperGuide 笔记与预览窗中，**左键单击** `PDF 第 N 页` 直接弹出预览窗；**`Cmd + 单击`**（macOS）/ **`Ctrl + 单击`** 直接跳原 PDF；编辑链接文字通过右键或键盘方向键移入。 | 否决方案 B（保留 Zotero 原生左键小条、仅悬停/旁侧小图标触发）：操作多一步、小按钮命中率低，且与预览窗交互不统一。 |
| 形态与交互（`0.3.24` 选型定案） | **方案 3 · 可拖动 & 钉住浮泡（Pin-able Floating Bubble）**：无全屏黑遮罩，智能锚定在链接旁带小尖角弹出（右侧窄栏自动向左伸出不遮挡笔记）；支持拖顶栏移动、右下角调大小、📌 钉住后边看图边读/写笔记且点新链接原地无缝切换；未钉住时点外部或按 `Esc` 收起。 | 替代 `0.3.23` 居中带黑遮罩的大弹窗：避免打断阅读上下文，支持对照原图/公式边读边写批注。 |
| 异常与隐私兜底 | 强制 `annotationMode: 0`；附件缺失、页码越界或 PDF 渲染失败时在浮泡内清晰提示并提供「直接打开 PDF」降级按钮；普通用户笔记链接 100% 不拦截；已钉住态不抢占笔记编辑器的 `+`/`-`/`0` 输入。 | 避免静默失败、抢切无关 PDF 标签页、吞字或误伤普通笔记。 |

## 实施步骤（已全部完成）

1. **链接解析与上下文识别（`src/lib/pdf-preview.js`）**：新增零依赖纯模块 `PG_PdfPreview`，实现 `parseOpenPdfUrl` / `isPreviewablePdfLink`（仅拦截带正整数 `?page=N` 的链接，放行扉页无页码 `PDF`）、`detectAnchorContext` / `extractLinkContext`（精准区分图/表/公式/阅读路线/代表文献及跨页公式编号）、`findCaptionForFigureOnPage` 与 `classifyLinkClick`（方案 A）。
2. **本地按需渲染与 LRU 缓存（`src/lib/pdf-preview.js` + `src/bootstrap.js`）**：实现带容量上限、并发去重、失败不缓存与 `clear()` 迟到写隔离的 `createPreviewCache`；封装 `renderPdfPreview` 复用 `documentOf` / `figureCatalog` / `figureBox` / `highResFigure`，强制 `annotationMode: 0`、`intent: 'print'`，图类裁图成功时顺带预填整页缓存实现秒切，找不到图框时自动降级展示高清整页。
3. **双端弹窗 UI 与事件桥接（`src/bootstrap.js` + `src/lib/render.js`）**：实现亮/暗色自适应轻弹窗（3px 折纸渐变顶饰带、类型徽章、`局部高清 / 高清整页` 切换、缩放与拖拽平移、「在 PDF 中打开第 N 页」、加载态与错误兜底卡片、`Esc`/遮罩关闭），统一挂载于顶层宿主窗口避免窄侧栏截断或污染 ProseMirror 撤销栈；在 Zotero 10 笔记编辑器与 PaperGuide 预览窗接入方案 A 拦截，普通手写笔记零误伤，关闭 PG-010 美化时预览能力仍保持可用，停用/关闭时彻底卸载清理。
4. **验证与交付**：新增 `tests/pdf-preview-test.cjs` 7 组离线与 VM 集成单测，更新 18 文件白名单打包 `dist/PaperGuide-0.3.23-dev.xpi`（SHA-256 `130ca101630dbf7416971d9b09d16b61ad89c78bd8b29cee36cfaf6672538de9`），通过全套离线回归、隔离 Zotero 10 全流程 E2E 与 Better Notes `3.3.6` 并存真机实测（2x Retina 亮/暗色截屏核验），并备份 `0.3.22` 至 `.local/backup-0.3.22-pre-0.3.23/` 后安全安装启用至日常 Zotero。

## 验收清单

- [x] 离线单测覆盖 `zotero://open-pdf` 链接解析（单页、跨页公式、图/表/章节上下文识别、异常 URL 兜底）与 LRU 缓存命中/淘汰/失败释放（`tests/pdf-preview-test.cjs` 7 组全通过）。
- [x] PaperGuide 预览窗及 Zotero 10 笔记编辑器（主窗右侧栏、独立笔记窗、PDF 侧栏、Better Notes `3.3.6` 并存）中，左键单击任意 `PDF 第 N 页` 均稳定弹出预览窗；普通手写笔记链接行为 100% 不受影响（实测 `s1g-plain-note-zero-collateral ok mdPrev=false`）。
- [x] 图类锚点优先展示局部高清裁图（实测 Raissi `Fig. 1` 为 `2200×1349`）并可一键切换整页（命中预填缓存 `101ms`、`1269×1732`）；公式、表格与阅读路线章节直接展示高清整页；弹窗内「在 PDF 中打开第 N 页」与 `Cmd/Ctrl + 单击` 均准确跳转。
- [x] 全程本地 `annotationMode: 0` 渲染、0 外部网络调用、绝不改写笔记 HTML（实测 `s1f-note-html-untouched ok`）或破坏撤销栈；插件关闭/停用后监听、弹窗、样式与缓存清理无残留（实测 `s4-clean-shutdown ok`）。
- [x] `make build` 全量回归与隔离 Zotero 10 真机实测（含 6 张 2x Retina 亮/暗色与附件缺失降级截图核验）通过，完成日常 Zotero 安全安装复核（`0.3.23`、`active: true`、8 份用户 JSON 哈希零变动）。

## 变更历史

| 日期 | 状态 | 依据与决定 |
| --- | --- | --- |
| 2026-12-26 | 已确认方案（待启动开发） | 完成可行性、复杂度与交互取舍分析；用户确认弹窗内跳原 PDF、全 `PDF 第 N 页`（含公式整页与阅读路线章节）支持、采用方案 A（左键单击预览 + `Cmd/Ctrl` 直跳），登记 `PG-011` 并同步 [ROADMAP.md](../ROADMAP.md)，暂未排期或启动开发。 |
| 2026-12-26 | 已验证并安装（`0.3.23`） | 完成 `src/lib/pdf-preview.js`、`src/bootstrap.js`、`src/lib/render.js` 与 `tests/pdf-preview-test.cjs` 初版居中弹窗实现并安装验收。 |
| 2026-12-26 | 已验证并安装（`0.3.24` · 方案 3 浮泡） | 用户通过 4 款交互式气泡原型选定**方案 3（可拖动 & 钉住浮泡）**：移除全屏黑遮罩，新增跨 content/chrome iframe 锚点坐标映射与 `computeBubblePlacement`（右侧窄栏自动向左伸出并带右向尖角），支持顶栏拖拽移动、右下角调大小、📌 钉住（边看边写 + 点新链接原地无缝切换，且仅在焦点位于浮泡内时响应 `+`/`-`/`0` 防吞字）及未钉住点外部（含跨 iframe 笔记正文）自动收起；修复公式整页模式隐藏按钮 CSS 优先级；`make build` 全套离线回归与隔离 Zotero 10 + Better Notes `3.3.6` 方案 3 真机实测（`PG011_S3_ALL_PASSED` + 4 张 2x 截屏核验）全部通过；`dist/PaperGuide-0.3.24-dev.xpi`（SHA-256 `86445bfc7124fb2e4ad6c17f824d177424335a22812ca8e8b86f576a09fc2c2d`）已备份 `0.3.23` 并安全安装启用至日常 Zotero。 |
