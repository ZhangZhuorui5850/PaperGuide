# PG-004 · 导读内容深度、公式排版与导出体验优化

**已完成并安装（0.3.1）** · 2026-12-21 登记 · 反馈版本 0.3.0 · 交付版本 0.3.1 · [返回路线图](../ROADMAP.md)

基于用户在 `0.3.0` + DeepSeek 下导出的真实 Raissi 2019（PINN）笔记样本，系统修复影响阅读深度、数学排版专业度与 Zotero Markdown 导出质量的 8 项具体问题。

## 真实样本问题与根因证据

1. **「重点图表与公式」6 条全为图/表、0 条核心公式**：[prompts.js](../src/lib/prompts.js) 的 `shape.visuals` 仅给单一 `figure` 示例，且无公式最低配额与独立公式本体字段（`formula`），导致模型跳过式 (3)/(4)/(7)–(10)/(15)–(19)。
2. **阅读路线第 5 条被拦腰截断为无主语半截句**：实测导出「这有助于判断作者“数据高效”主张的适用条件与不确定性（见下方图表公式详析）」。根因在 [parse.js](../src/lib/parse.js) `dedupeRouteAndVisuals()` 使用 4 字段大包 2-gram 比对并粗暴逐句删除，删除了前件却保留了回指词「这」开头的后句。
3. **跨区块数值三遍复读与模板腔**：Navier–Stokes `1% / 0.078% / 4.67%` 与 Table A.1/A.4 异常值在 `features` / `visuals` / `limits` 重复 3 次；`visuals` 机械重复「支持作者关于……的观测」；摘要直译「具有任意数量级数的任意高精度」且未附注正文缩写 `PINN`；`paperType` 将跨学科 PINN 误判为单一 `机器学习`。
4. **Zotero 导出 Markdown 出现 `&#x4E0A;`、`&#x76F8;`、`&#x652F;` 中文实体乱码**：[render.js](../src/lib/render.js) 输出 `<strong>读法/变量：</strong>上图…`，全角冒号处于 `</strong>` 内部且紧接汉字，触发 CommonMark §6.2 右侧定界冲突，迫使导出器转义首字。
5. **数学公式排版细节不专业**：`$MSE_u$` / `$MSE_f$` 渲染为斜体乘积 $M\cdot S\cdot E_u$；`$6.7\mathrm{e}{-4}$` 偏程序日志风格；`1%的` / `10%噪声` 缺空格；徽章 `图` 与链接之间缺真实空格导致粘连；`[作者主张]` 导出为 `\[作者主张]` 带反斜杠噪音。
6. **手写区冗长与「📄 摘要原文」层级归属错误**：手写区含 15 个空 `###` 三级标题占近半篇幅；`<h3>📄 摘要原文</h3>` 紧接在 `<h2>🤔 个人总结</h2>` 后，大纲归属错误。

## 优化范围与分层

- **A 层（0 费用「离线重排」立即生效）**：
  - [math.js](../src/lib/math.js)：多字母数学缩写正体化（`MSE` → `\mathrm{MSE}`，双字母无量纲数严格上下文门控防误伤 `$Re^{i\theta}$`）、数学节点内科学计数法美化（`$6.7\mathrm{e}{-4}$` → `$6.7 \times 10^{-4}$`）、`%`/`‰`/`℃` 与中文自动空格、加粗尾部冒号外提防 CommonMark 实体转义。
  - [parse.js](../src/lib/parse.js)：重写 `dedupeRouteAndVisuals()` 安全切句（保护 `$...$` 与括号）、提高单字段重叠阈值并加入中文/英文回指句首守卫；新增无冲突 `visuals[].formula` 字段（不占用 `equation` 别名）；`normalizePaperType()` 支持复合跨学科自动归一为 `interdisciplinary`；补齐 `mergePartialResult` 与 `upgradeCacheRecord` 幂等去重。
  - [render.js](../src/lib/render.js)：冒号移出 `<strong>` 并按公式/图表细分标签（`结论与边界` 替代 `支持结论`）；支持 `visuals[].formula` 独立 `<pre class="math">` 块级展示；徽章后显式补空格；`[作者主张]`/`[实验观测]`/`[AI 推断]` 渲染为柔和 `<span>〔…〕</span>` 徽章（零 `\[` 噪音）；「📄 摘要原文」提升为独立 `<h2>`；新增 `手写区模板=精简|完整`（默认 `精简`，绝不代写结论）。
- **B 层（提示词升级 v3，无损迁移）**：
  - [prompts.js](../src/lib/prompts.js) + [window.xhtml](../src/window.xhtml) + [bootstrap.js](../src/bootstrap.js)：`PROMPT_VERSION` 升至 `3`，强制含方程论文在 `visuals` 含至少 1–2 项核心公式并填写 `formula` 本体、`shape.visuals` 改为双示例（公式 + 图表）、明确 `features`/`visuals`/`limits` 单主责防三遍复读、禁止「支持作者关于…的观测」套话、追问关键前提与选型条件、优化翻译去直译腔与正文缩写附注；迁移条动态识别 v1/v2 → v3，100% 保留用户服务、模型、密钥、开关与自定义分区。

## 验收清单

- [x] **离线重排即刻改善（0 费用）**：对既有 0.3.0 缓存离线重排后，零 `<strong>...：</strong>汉字`（根治 `&#x4E0A;`）、徽章与链接有空格、`%` 后有空格、`$MSE_u$` 转 `$\mathrm{MSE}_u$`、`$6.7\mathrm{e}{-4}$` 转 `$6.7 \times 10^{-4}$`、`〔作者主张〕` 柔和徽章、「📄 摘要原文」升为独立 `<h2>`、默认精简手写区零空段且零代写。
- [x] **防误伤保护**：`$Re^{i\theta}$` 复数表达式不被误改为 `\mathrm{Re}^{i\theta}`；裸正文 `MSE_u` 保持 `MSE<sub>u</sub>`；货币 `$100`、URL、蛇形 `my_var_name` 零误伤；非法 LaTeX 安全降级且全程防 XSS。
- [x] **解析防截断与公式本体**：`dedupeRouteAndVisuals()` 绝不产出回指词开头的半截句；`visuals[].formula` 渲染为独立 `<pre class="math">` 且绝不嵌套在 `<p>` 内；复合跨学科标签归一为 `interdisciplinary`。
- [x] **v3 提示词与无损迁移**：旧 v1 / v2（0.2.x / 0.3.0）设置无报错加载，`needsPromptMigration()` 准确识别，动态迁移条一键升级到 v3 并保留所有服务/模型/开关/自定义分区。
- [x] **测试与真机交付**：Node 24 全量离线单测 + 真实 Raissi 2019 结构离线对照回归通过；隔离 Zotero 10 真机验证预览窗 KaTeX 与笔记渲染通过；构建 `0.3.1` XPI 安装至日常库并推送 GitHub。

## 变更记录

| 日期 | 状态 | 依据与决定 |
| --- | --- | --- |
| 2026-12-21 | 开发中 | 基于用户真实 Raissi 2019 导出样本，经三路 Agent 集群审计定位 8 项内容、排版与导出问题，登记 PG-004 并启动 0.3.1 改造。 |
| 2026-12-21 | 已交付（0.3.1） | 完成提交 `bc8e6ee`（`math.js`/`parse.js`/`prompts.js`/`render.js`/`window.xhtml`/`bootstrap.js`/`manifest.json`）与 `19e5b7d`（`math-test.cjs` 16 项、`prompts-parse-test.cjs` 21 项、`render-test.cjs`、`workflow-test.cjs` 18 场景、`trial.js`）。隔离 Zotero 10 真机实测 `pg002-preview-katex ok count=9 display=2 size=100x22 btnBg=rgb(255, 255, 255)`、精简手写区 6 个三级标题。构建 `dist/PaperGuide-0.3.1-dev.xpi`（SHA-256 `955f0374f29564647e803c76740947c49b577cf6920cc77c47df800a8a2ac315`）并安装启用至日常 Zotero 10。 |
