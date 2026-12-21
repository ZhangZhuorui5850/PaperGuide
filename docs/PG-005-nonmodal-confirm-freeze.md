# PG-005 · 修复等待发送确认时原生模态弹窗冻结与窗口锁死

**已修复并安装（0.3.2）** · 2026-12-21 登记 · 反馈版本 0.3.1 · 修复版本 0.3.2 · [返回路线图](../ROADMAP.md)

## 复现、预期与实测

- **用户反馈场景**：点击「生成 AI 导读」后，Zotero 打开了论文 PDF 标签页；随后用户从菜单点击「进行中」查看进度，应用出现无响应（Not Responding），只能强制结束 Zotero 进程。
- **日常库现场证据**：连续两次异常中断（`task-2` 耗时 9.45s、`task-3` 耗时 10.13s）的 `active-task.json` 均停留在 `status: "confirming"`、`phase: "confirm"`、`lastMessage: "等待确认 · 22 页正文及页面图像"`。
- **预期**：提取 22 页 PDF 后应平稳提示用户确认发送范围与预计调用次数；无论预览窗口在前台、被遮挡还是已关闭，从菜单点击状态入口都能秒级唤起可见的确认界面，全程不冻结主窗口或预览窗。

## 根因证据（隔离 Zotero 10.0.11 / Gecko 140 实测）

1. **排除 CPU/PDF 提取卡死**：22 页 Raissi PDF 提取耗时 `9.70s`（与现场 9.45s/10.13s 完全吻合），期间 50ms 事件循环心跳最大停顿仅 `42–73ms`（0 次 ≥100ms 停顿）。
2. **主根因 — 同步模态 `Services.prompt.confirm(panel)` 冻结窗口并与 `openTaskCenter()` 冲突**：
   - 读完 PDF 后，[bootstrap.js](../src/bootstrap.js) 同步调用 `Services.prompt.confirm(pWin, 'PaperGuide · 确认发送', ...)`，在 macOS Gecko 140 上打开 `commonDialog.xhtml`（`MODAL_TYPE_WINDOW = 3`、`layer = 8`），将 `panel` 置入 `isInModalState() === true`（其全部 JS 定时器与 DOM 交互 100% 冻结，50ms 心跳 `0 ticks`）。
   - 当主窗口 `win` 盖住 `panel` 时，从菜单点击「进行中」触发 `openTaskCenter()` → `panel.focus()`：macOS 原生窗口层上 `panel` 无法提至 `win` 之前，但 Gecko 内部 `Services.focus.activeWindow` 却从 `commonDialog.xhtml` 被劫持到已模态冻结的 `panel`，导致界面完全无法响应；若退化到 `pWin = win/null`，则直接锁死整个 Zotero 主窗口；若叠加触发关窗或排队弹窗，更会叠加 2 个同步 `commonDialog` 形成嵌套模态死锁。
3. **诱因 — Zotero 10 `Zotero.Reader.open` 对未加载旧标签无视 `openInBackground: true`**：
   - 当论文已有未加载的会话恢复标签时，Zotero 10 会执行 `Zotero_Tabs.select(existingTabID, false)` 强行切至 PDF 标签页，使用户转向主窗口查看并在 9.7s 确认弹出时踩中上述模态锁死。

## 修复方案

1. **彻底移除发送前确认的同步模态弹窗**：在 [window.xhtml](../src/window.xhtml) `#taskBar` 下方新增异步非模态确认面板 `#confirmBox`（Promise 等待用户点「确认发送」或「取消（不发送）」），覆盖 `analyze()` 与 `analyzePartial()`；与取消令牌 `token`、`appQuitting`/`shutdown` 联动，支持关窗后重开自动恢复显示确认区，全程零模态阻塞。
2. **后台/遮挡友好提醒与菜单状态明示**：进入 `confirm` 阶段时，菜单文案明确显示「待确认发送：…（点击查看）」，父菜单显示「PaperGuide（待确认）」；若预览窗已关闭或不在前台，弹出可点击的 `Zotero.ProgressWindow` 提醒（点击唤起并聚焦预览窗）。
3. **消除 `documentOf(pdf)` 意外切标签**：打开 PDF 前记录主窗口当前 `selectedID`，若 `Zotero.Reader.open(..., { openInBackground: true })` 触发旧标签强切，自动静默切回原标签页并保持原前台窗口不被抢焦。
4. **全局模态弹窗防重入守卫**：对剩余关窗/排队提示增加互斥保护，并在 `openTaskCenter()` 中保护焦点恢复，杜绝嵌套 `commonDialog` 死锁。

## 验收清单

- [x] 发送前确认全程不调用 `Services.prompt.confirm`，`win.windowUtils.isInModalState() === false`、`panel.windowUtils.isInModalState() === false`、`commonDialog` 数为 `0`。
- [x] 进入 `confirm` 阶段时，菜单明确显示「待确认发送」，主窗遮挡预览窗时点击菜单可毫秒级把预览窗带到前台；预览窗关闭后点击菜单可重新打开并展示同一待确认卡片。
- [x] 点击「确认发送」立即继续请求；点击「取消（不发送）」或点击「取消任务」均立刻释放占用且 0 联网请求。
- [x] `documentOf(pdf)` 遇到未加载旧标签时不再把用户强行切离当前标签页。
- [x] 离线 19 场景回归测试 + 隔离 Zotero 10 真机非模态确认实测通过，安装 `0.3.2` 至日常库核验可用并推送 GitHub。

## 变更记录

| 日期 | 状态 | 依据与决定 |
| --- | --- | --- |
| 2026-12-21 | 开发中 | 采集用户日常库两次 9–10s 卡死现场并在隔离 Zotero 10 完整复现，定位 `Services.prompt.confirm(panel)` 同步模态冻结 + `openTaskCenter()` 焦点撕裂 + `Zotero.Reader.open` 旧标签强切根因，启动 0.3.2 非模态确认根治修复。 |
| 2026-12-21 | 已修复（0.3.2） | 完成提交 `eb3e43d`（`window.xhtml` 新增 `#confirmBox` 非模态确认面板、`bootstrap.js` 移除真实 UI 中发送前 `Services.prompt.confirm` 并补遮挡提醒/`documentOf` 切回原标签/全局 `modalPromptOpen` 互斥、`tasks.js` 菜单明示 `待确认发送：`）与 `81f23c3`（`workflow-test.cjs` 19 场景 + `trial.js` Check 8）。隔离 Zotero 10 真机实测 `pg005-nonmodal-confirm ok httpCalls=1 winTicks=39 panelTicks=36 maxWinGap=68ms`，`commonDialog === 0` 且两窗均非模态。构建 `dist/PaperGuide-0.3.2-dev.xpi`（SHA-256 `f6297c438952f877dadd80e4e56588dfb441a71430eb22e5822cc22399028065`）并安装启用至日常 Zotero 10。 |
