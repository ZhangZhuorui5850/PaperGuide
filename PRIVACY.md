# 隐私与数据边界说明

适用版本：`PaperGuide 0.3.6+`（Zotero 10）。本文件直白说明插件在本地保存什么、什么情况下会联网发送什么、以及如何迁移、清理与彻底卸载。相关使用与架构细节见 [使用说明](docs/USAGE.md)、[开发与验证](docs/DEVELOPMENT.md) 与 [PG-003](docs/PG-003-provider-and-distribution.md)。

PaperGuide 是纯本机 Zotero 10 插件，**没有自建中转服务器，没有统计遥测**。从 `0.3.6` 起，[src/manifest.json](src/manifest.json) 接入了 Zotero 10 原生插件自动更新地址（托管于 GitHub Pages 的静态 `updates.json`），仅用于检查兼容新版本与从 GitHub Releases 下载经 SHA-256 校验的安装包（详见下文第三节，可在 Zotero 插件设置中随时关闭）。

---

## 一、永远留在本地的数据

以下内容只保存在你的本机 Zotero 环境中，**永远不会**由 PaperGuide 发送到任何外部服务器：

1. **API Key 与凭据**
   - 仅保存在本机 Zotero 登录管理器（`Services.logins`，按服务商官方域名隔离，realm 为 `PaperGuide`；DeepSeek 模式兼容只读旧 Better Notes PaperNote 凭据，不会修改旧凭据）。
   - 绝不写入 `settings.json`、子笔记、本地缓存、任务历史或代码仓库；点击「保存设置」不联网。
2. **你的个人笔记与 Zotero 独立 PDF 批注**
   - 文库中已有的个人笔记、手写区内容，以及你在 Zotero PDF 阅读器中创建的高亮、下划线、附注等独立批注对象，**永远不会**加入模型输入。
   - 生成页面渲染图与可选关键原图裁切（`嵌入关键原图=开启`）时，插件在渲染层强制传入 `annotationMode: 0`（见 [src/bootstrap.js](src/bootstrap.js)），排除私人高亮与标注。
3. **本机设置、离线缓存与临时页图**
   - 全部存放在当前用户的 Zotero 配置目录（Profile Directory）下的 `PaperGuide/` 子目录中：
     - `settings.json`：阅读设置与自定义提示词分区。
     - `<digest>.json`、`index.json`、`.part`、`.pending`：本地结果缓存、索引、长文分批中间证据与解析失败待恢复文件。
     - `figures-<摘要>.json` 保存逐图补充、来源、核验过的原文短引和图注，不保存发送的页图。关闭本地缓存时不写入。
     - `job-*`：单次任务渲染的临时页图目录，任务结束后立即清理，Zotero 下次启动时自动清扫异常残留。
   - 这些本地文件不会经由 Zotero 笔记或第三方服务同步。
4. **群组库与含保密标签的条目（强制仅本地建卡）**
   - 非当前个人库（群组库）的文献，以及带有 `#confidential`、`confidential`、`#保密`、`保密`、`#涉密`、`涉密` 标签（不区分大小写）的条目，在代码中强制拦截，**仅允许「仅本地建卡」**，不会发送至任何外部 API。
5. **离线操作与离线公式渲染**
   - 「仅本地建卡」与「离线重排」均为 **0 次联网请求**。
   - 预览窗口的数学公式排版通过离屏 `resource://zotero/note-editor/editor.html` 离线复用 Zotero 10 内置 KaTeX 0.16.22 与本地字体，不访问任何外部 CDN。

---

## 二、仅在明确确认后发往所选官方 API 的数据

PaperGuide **不会静默发起付费或联网请求**。无论是普通生成、重新生成、分模块刷新，还是串行队列中的下一篇联网任务，都必须先弹出确认窗口，明确列出目标服务商、模型、读取范围、页数与预计调用次数，**仅在你点击确认后**才会直接发送到你选择的官方 HTTPS 端点（见 [src/lib/prompts.js](src/lib/prompts.js)）：

- DeepSeek：`https://api.deepseek.com/chat/completions`
- OpenAI（实验入口）：`https://api.openai.com/v1/chat/completions`
- Gemini（实验入口）：`https://generativelanguage.googleapis.com/v1beta/openai/chat/completions`

按所选模式与操作，实际发送的数据范围如下：

| 模式 / 操作 | 发送到所选官方 API 的内容 | 不发送的内容 |
| --- | --- | --- |
| **逐图解读**（单图、重新解读或批量补缺） | 题名、逐图提示词、图注、对应页文字、最多三个带页码的正文引用前后文片段（合计最多 1350 字符，合并重叠片段并按剩余预算补全后文，确认框列出引用页，不附加这些页的图像）、该图裁片或无独立批注的整页图像。每张图单独请求 | 其他页图、笔记和独立批注。检查历史和离线补齐不联网 |
| **仅摘要模式** / **仅重译题摘** | 文献题名、摘要原文与对应提示词 | PDF 正文、页图、个人笔记、独立批注 |
| **全文图文模式** / **仅重析图表公式** | 题名、摘要、提示词，以及 PDF 每页提取的文字层与页面渲染图像（长文超分批阈值时逐批发送页图与文字层，再发送批次证据文本汇总） | 个人笔记、Zotero 独立批注、API Key 以外的其他本地文件 |
| **仅重写导读**（全文模式下） | 题名、摘要、提示词与 PDF 正文文字层（仅摘要模式下仅发题名与摘要） | 个人笔记、Zotero 独立批注 |

> [!WARNING]
> **关于已烧录在 PDF 文件中的笔迹与内容**
> `annotationMode: 0` 只能排除 Zotero 独立保存的批注对象。如果手写笔迹、批改痕迹、私密批注或水印已经被**直接烧录（flattened）在 PDF 原文件本身**里，它们会作为 PDF 画面的一部分随页面渲染图发往所选 API 服务商。对于未公开审稿稿件、涉密报告或含敏感内容的 PDF，请为其添加 `#保密` / `#confidential` 标签，或主动选择「仅本地建卡」。

数据发送到外部 API 后，其在服务商侧的留存周期与数据处理政策，取决于你在对应官方服务商账号下的服务协议。

---

## 三、Zotero 原生插件更新检查（0.3.6 起）

为避免用户每次手动下载安装包，`0.3.6` 起启用 Zotero 10 内置的 `AddonManager` 原生更新检查机制：

1. **访问的外部服务与端点**
   - **更新清单（GitHub Pages）**：`https://zhangzhuorui5850.github.io/PaperGuide/updates.json`（仅在 Zotero 例行检查插件更新或用户手动点击「检查更新」时，由 Zotero 发起匿名 HTTPS `GET` 请求 `mozAnon: true`）。
   - **安装包与发行说明（GitHub Releases）**：仅在检测到与当前 Zotero 10 兼容的新版本并执行升级时，才从 `https://github.com/ZhangZhuorui5850/PaperGuide/releases/download/...` 下载正式 `.xpi`，由 Zotero 强制校验清单中的 `sha256` 哈希（哈希不匹配或版本不兼容均会被拒绝）；发行说明链接指向 `https://github.com/ZhangZhuorui5850/PaperGuide/releases/tag/...`。
2. **数据边界**
   - 更新检查由 Zotero 引擎直接向静态托管地址发起，**绝不附带** PaperGuide API Key、文库条目、论文 PDF、笔记、本地缓存或自定义遥测 ID。
   - GitHub Pages / GitHub Releases 作为第三方静态托管基础设施，会按标准 HTTPS 协议接收常规网络请求信息（如 IP 与通用客户端请求头），受 GitHub 隐私政策约束。
3. **如何关闭**
   - 你可以在 Zotero「工具 → 插件」中关闭 PaperGuide 的自动更新，或在 Zotero 高级设置中调整 `extensions.update.enabled`。关闭后仍可随时从 GitHub Releases 手动下载 `.xpi` 安装或离线使用本地功能。

---

## 四、`active-task.json` 与 `history.json` 的严格白名单策略

任务运行快照与本地历史均由 [src/lib/tasks.js](src/lib/tasks.js) 通过**严格白名单序列化**生成，并对简短文本字段（如错误提示）执行自动敏感凭据脱敏（屏蔽 `sk-...`、`AIza...`、`Bearer ...`、`api_key=`、`password=` 等模式）：

- **`active-task.json`（运行中任务快照）**
  - **用途**：仅用于 Zotero 异常退出重启后识别中断任务与可复用批次，正常结束后自动删除。
  - **仅保存**：任务 ID、状态、阶段、文献/PDF 标识符与标题、操作模式、服务商、模型、缓存/范围开关、页数与请求进度、时间戳与脱敏后的简短状态信息。
- **`history.json`（本地任务历史）**
  - **用途**：在预览窗「任务历史」面板查看近期任务状态、耗时与用量。
  - **仅保存**：任务 ID、文献/PDF 标识符与短标题、操作模式、终态（完成/取消/失败/超时/中断）、服务商、模型、起止时间与耗时、请求次数、服务端实际返回的 token 用量、脱敏后的简短错误原因、保存的子笔记 ID。
  - **保留与控制**：默认仅保留最近 **30 条 / 30 天**（可在阅读设置中调整 `历史保留条数=1–200`）；支持在阅读设置中设为 `任务历史=关闭` 彻底停用记录，并可在「任务历史」面板点击**「清除历史」**一键永久清空。
- **两份文件均绝不保存**：API Key / 密码、PDF 正文 `pageTexts`、页面渲染图、原图裁片、完整提示词、完整 HTTP 请求体或模型原始响应文本。

---

## 五、换机、备份与彻底卸载清理指南

### 换机与备份

1. 退出新旧两台设备上的 Zotero 后再操作文件。
2. 如需迁移个人设置，仅按需复制 Zotero 配置目录下的 `PaperGuide/settings.json`，并在新机通过「工具 → PaperGuide → 阅读设置 → 设置密钥」单独重新录入 API Key。
3. **不要**把包含论文正文缓存（`<digest>.json`、`.part`、`.pending`）的整个 `PaperGuide/` 目录直接同步到公开网盘，也不要将私人 PDF、未脱敏缓存、完整配置或 API Key 附在问题报告中。
4. 已保存到 Zotero 文库中的原生子笔记（含开启原图裁切时生成的原生嵌入式图片附件）属于普通 Zotero 数据，会随你原本的 Zotero 同步方式流转，不依赖插件本身。更多本机迁移与回滚细节见 [MIGRATION.md](docs/MIGRATION.md)。

### 彻底卸载与本地清理

1. **卸载插件**：在 Zotero「工具 → 附加组件」中移除 PaperGuide，然后正常退出 Zotero。
2. **清理本地数据目录**：打开你的 Zotero 配置目录（Profile Directory），删除其中的整个 `PaperGuide/` 文件夹。这会彻底清除 `settings.json`、`history.json`、`active-task.json`、`index.json`、所有缓存 `.json`/`.part`/`.pending` 以及临时 `job-*` 目录。
3. **清理本机保存的 API Key（可选）**：如不再保留凭据，可在 Zotero 登录管理器中移除 realm 为 `PaperGuide`（对应 `api.deepseek.com` / `api.openai.com` / `generativelanguage.googleapis.com`）的条目。旧 Better Notes `PaperNote` 凭据独立存放，不受影响。
4. **已保存的子笔记**：卸载插件与删除 `PaperGuide/` 目录不会删除你已保存到文库中的子笔记，你可以按需在 Zotero 中自行保留或删除。
