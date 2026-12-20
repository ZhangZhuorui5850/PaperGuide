# PG-002 · 标准数学公式渲染（预览窗口与笔记一致）

**已完成并安装（0.3.0）** · 2026-12-20 登记 · 反馈版本 0.2.1 · 交付版本 0.3.0 · [返回路线图](../ROADMAP.md)

用户希望导读中的数学公式渲染为标准的数学排版（如斜体变量、分式、积分求和、规范上下标与行间居中公式），而不是普通英文字母或原始 LaTeX 代码。当前在预览窗口与部分子笔记公式中仍显得像普通英文字母。以下优先级为建议，未指定发布版本。

## 反馈与根因证据

用户反馈在查看导读数学公式时，页面上看到的似乎只有英文字母，不是标准的数学公式排版。

结合当前基线代码排查，原因来自 3 处叠加：

1. **预览窗口未接入 KaTeX 渲染**（[window.xhtml](../src/window.xhtml#L29-L30)）：预览窗口对 `<span class="math">` 和 `<pre class="math">` 仅设置了等宽字体样式，未调用 KaTeX（如复用 Zotero 10 内置 KaTeX 或轻量本地渲染），导致所有已生成的原生数学节点在预览窗里直接显示原始 `$...$` / `$$...$$` 英文代码，只有保存到 Zotero 子笔记后才由笔记编辑器渲染。
2. **简单行内公式被主动降级为普通 HTML 文本**（[math.js](../src/lib/math.js#L193-L222)、[#L385-L388](file:///Users/zhangzhuorui/Code/mine/PaperGuide/src/lib/math.js#L385-L388)）：`tokenizeMathAndUrls()` 对 `$...$` 仅在命中 `isComplexLatex()`（含 `\frac`/`\sum`/`\partial` 等复杂命令或同时含上下标）时才输出 Zotero 原生公式节点 `<span class="math">`，其余简单公式（如 `$u_t + u u_x = 0$`、`$f(x) = ax + b$`、`$\alpha_1$`）走 `renderReadableMath()` 转为普通字体与 `<sub>`/`<sup>`，即便存入 Zotero 子笔记也不会以 KaTeX 标准数学字体渲染；此外尚未解析 `\(...\)` 与 `\[...\]` 定界符。
3. **提示词允许并默认示例纯文本/ASCII 写法**（[prompts.js](../src/lib/prompts.js#L105)）：公共格式规则写明“简单变量和上下标可使用 Unicode 或 ASCII 下标，复杂公式可使用行内 LaTeX”，未要求对关键方程与数学表达统一输出规范 LaTeX（`$...$` / `$$...$$`），导致模型常直接输出裸英文字母表达式。

## 范围与待定决策

- **预览窗口所见即所得**：研究在 [window.xhtml](../src/window.xhtml) 中离线复用 Zotero 10 内置 KaTeX 资源（不联网、不破坏 XPI 轻量化和零外部依赖原则）或同源渲染 `<span class="math">` / `<pre class="math">`，渲染失败时仍回退可读文本。
- **扩大 Zotero 原生数学节点覆盖范围**：评估在 [math.js](../src/lib/math.js) 中将合法的行内数学表达式（`$...$`、`\(...\)`）与块级公式（`$$...$$`、`\[...\]`）统一输出为 `<span class="math">` / `<pre class="math">`，同时保护货币符号（`$100`）、普通英文词、URL 和代码/蛇形标识符不被误判，并验证在 Zotero 10 笔记编辑器中的编辑、复制和搜索体验。
- **提示词与关键公式字段规范**：在 [prompts.js](../src/lib/prompts.js) 中明确关键公式（`visuals` 中 `equation`/`derivation`）及行内数学量优先使用标准 LaTeX（`$...$` / `$$...$$`），保持对旧 v1/v2 缓存和旧提示词的兼容与离线重排可用。

## 验收清单（建议 P0）

- [x] **预览窗口标准渲染**：预览窗口中 `<span class="math">` 与 `<pre class="math">` 离线渲染为标准数学排版（与保存后的 Zotero 10 子笔记一致），不显示裸 `$...$` 源码；语法非法或渲染失败时降级为可读文本，不报错、不崩溃。
- [x] **Zotero 笔记覆盖完整**：行内公式（含方程、关系式、带上下标数学变量）与独立块级公式均能生成 Zotero 10 原生 `<span class="math">` / `<pre class="math">`（配合 `data-schema-version="9"`），并在 Zotero 笔记编辑器中正确渲染、可点击编辑与复制。
- [x] **解析兼容与安全保护**：支持 `$...$`、`$$...$$`、`\(...\)`、`\[...\]`；不误伤货币金额（如 `$100`）、URL、蛇形变量名（`foo_bar`）；全程转义防 XSS，不渲染模型原始 HTML。
- [x] **离线重排与旧缓存兼容**：对已有缓存执行「离线重排」可立即生效新公式渲染规则，0 次联网请求；提示词更新不静默覆盖用户自定义设置。
- [x] **测试验证**：在 [math-test.cjs](../tests/math-test.cjs)、[render-test.cjs](../tests/render-test.cjs) 补齐回归用例，并在 Zotero 10 隔离库同时验证预览窗口与保存后笔记编辑器的真实 KaTeX 渲染效果。

## 变更记录

| 日期 | 状态 | 依据与决定 |
| --- | --- | --- |
| 2026-12-20 | 待排期 | 用户反馈数学公式目前看起来只有英文字母，希望渲染为标准数学公式；排查预览窗缺 KaTeX、简单公式降级及提示词规则三处根因并登记需求。未指定发布版本。 |
| 2026-12-20 | 已交付（0.3.0） | 完成提交 `069aa84`（`math.js` 扩展原生 KaTeX 节点覆盖及 `\(...\)`/`\[...\]`、`prompts.js` 标准 LaTeX 规则、`render.js` 防止 `<p><pre class="math">` 非法嵌套）、`1eb3256`（`window.xhtml` + `bootstrap.js` 离线复用 Zotero 10 内置 `note-editor` KaTeX 0.16.22 与字体，CSSOM 仅抽取 `@font-face` + `.katex` 不污染界面样式，失败安全降级可读文本，保存笔记保持纯 schema v9 数学节点）、`5dab71c`（`workflow-test.cjs` Scenario 15 端到端与离线重排验证）、`55e6ff1`（`tests/trial.js` 隔离 Zotero 10 真机实测 `pg002-preview-katex ok count=8 display=1 size=100x22 btnBg=rgb(255, 255, 255)` 与 `editor math=4`）。已构建 `dist/PaperGuide-0.3.0-dev.xpi`（SHA-256 `ddb95c83e1b414e7b59ba2ea13010b02f920f1be8977b1c96177afc5b199f2fb`）并安装启用至日常 Zotero 10。 |
