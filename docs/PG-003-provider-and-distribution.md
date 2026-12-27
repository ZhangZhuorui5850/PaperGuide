# PG-003 · 多模型接入评估与公开分发准入准备

**已公开分发 · 0.3.25 标签部署及公网原生升级已验证 · 多模型评估未完成** · 2026-12-20 登记 · 基线版本 0.3.0 / 当前发布 0.3.25 · [返回路线图](../ROADMAP.md)

本记录对应路线图阶段 5（P3）两项远期评估：一是对多模型与不同接入架构做客观对比并建立可复现的真实 API 复核检查表；二是在决定是否公开分发前，完成源码来源与许可、更新机制、版本兼容、隐私边界与干净安装验收的准入梳理。当前项目定位仍为个人自用版，所有架构变更与公开发布均须在有明确需求与独立验证证据后再推进。

## 场景与范围

- **背景**：截至 `0.3.0`，PaperGuide 已完成阶段 1–4、[PG-001](PG-001-task-center.md)（任务中心、串行队列、通知与本地历史）与 [PG-002](PG-002-math-rendering.md)（预览窗与子笔记一致的标准数学公式渲染），所有离线回归与 Zotero 10 隔离库模拟实测均已通过。但跨模型真实论文导读质量尚未花钱横向实测，且当前安装包仍面向个人本机使用（`paperguide@local.zotero`，无自动更新，未声明开源协议）。
- **纳入范围**：
  1. 四类模型接入路径的架构对比、诚实证据盘点、阶段推荐结论与真实 API 复核检查表。
  2. 公开分发前的来源许可、自动更新模板（[updates.json.example](updates.json.example)）、Zotero 10 兼容边界、隐私文档（[PRIVACY.md](../PRIVACY.md)）与干净安装验收清单。
- **初始评估不纳入范围**：不修改现有插件代码、不启用自动更新、不发起付费 API 调用、不引入聊天主界面或必需的远端服务（延续 [项目历程与产品原则](JOURNEY.md)）。

---

## 第一部分：多模型与接入架构评估（阶段 5 · 第 1 项）

### 实测证据诚实说明

- **早期真实 API 实测基线**：仅 `0.1.1` 版本在单次明确授权下，使用 DeepSeek `deepseek-flash` 对 Raissi et al. (2019) 22 页期刊版 PDF 执行过 1 次全文图文生成（单次请求，59,425 tokens，人工主观对照评分为 `7.3/10`，详见 [RAISSI.md](RAISSI.md)）。
- **尚未完成的真实对比**：`0.2.x` / `0.3.0` 的 v2 提示词、标准 LaTeX 公式规则、分模块刷新，以及 DeepSeek / OpenAI / Gemini / 本地多模态模型之间的横向对比，**均尚未执行真实付费或真机跑分**。下表严格基于协议机制、已实现的接口约束（[prompts.js](../src/lib/prompts.js)）与工程运维特性分析，**不提供任何虚构评分或未经实测的横向排名**。

### 四种接入路径客观对比

| 接入路径 | 导读与公式视觉质量 | 单篇成本 | 隐私边界 | 维护与合规负担 |
| --- | --- | --- | --- | --- |
| **1. 官方直连 API**（DeepSeek / OpenAI / Gemini，当前方案） | **已有基线，横向待实测**：仅 DeepSeek `0.1.1` 有单篇真实样本（[RAISSI.md](RAISSI.md)）；OpenAI 与 Gemini 已预留官方 OpenAI 兼容端点（[prompts.js](../src/lib/prompts.js)），视觉公式/图表与 v2 提示词表现待授权实测。 | **按实际 token 透明计费**：发送前弹窗明示页数与请求次数，配合本地缓存、离线重排（0 请求）与分模块刷新可控成本；参考基线单篇 22 页约 5.9 万 tokens。 | **较高（可控直连）**：仅在用户确认后直连所选官方 HTTPS 端点，无第三方中转；密钥仅存本机 Zotero 登录管理器；个人笔记与独立批注不上传，但全文页图仍会发往所选服务商（见 [PRIVACY.md](../PRIVACY.md)）。 | **最低**：零后端运维，纯客户端 9 文件插件；遵循官方 API 服务条款，仅需跟进模型名与字段兼容。 |
| **2. 订阅授权 / Web 会话桥接**（逆向或 Cookie 代理 ChatGPT / Gemini 网页订阅） | **未实测且不稳定**：网页端常附带隐式系统提示、会话截断或隐蔽降级模型，难以稳定保证严格 JSON 与页码锚点结构输出。 | **边际表面为 0（受限于订阅配额）**：易触发频控、验证码或风控封禁，长文多批稳定率不可预期。 | **差**：需持有高权限账号 Cookie / 会话令牌，若经第三方代理或本地桥接进程，存在凭证泄露与账号越权风险。 | **极高且高合规风险**：通常违反服务商用户协议（ToS），面临封号风险；网页接口/反爬频繁变动导致持续失效，无法作为可靠分发方案。 |
| **3. 本机模型**（Ollama / LM Studio / MLX 视觉多模态模型） | **未实测（受本机硬件约束）**：通用文本摘要可行，但对 20+ 页高分辨率学术 PDF 页图、密集公式与附录小表的长上下文视觉理解，消费级本机显存/内存下质量与严格 JSON 稳定性通常明显弱于云端旗舰模型。 | **API 费用为 0，硬件与电耗/等待成本高**：高配本机设备门槛高，多页图像编码耗时显著拉长。 | **最优（完全离线）**：PDF 文字、页图与提示词全程不出本机，适合高度涉密或未公开审稿材料。 | **中等偏高**：需用户额外安装维护本地推理服务与模型权重，配置上下文长度与视觉格式兼容；插件侧需扩展自定义 `localhost` 端点与超时策略。 |
| **4. 自建中转服务器**（统一聚合网关 / 托管推理代理） | **与所选底层模型一致**：本身不直接提升导读质量，仅在多模型路由或额外预处理上有扩展空间。 | **叠加成本**：除模型 API 费用外，新增服务器、带宽、监控与对象存储开销；公开发布还需账务/配额管理。 | **较差（新增信任边界）**：论文全文与页图需经由自建服务器中转，即便是个人自建也增加了日志留存、传输与服务器安全防护面。 | **高**：引入后端部署、证书、鉴权、限流、故障排查与隐私合规义务，违背当前“无服务器、本机插件”轻量化原则。 |

### 阶段推荐结论

1. **当前个人版坚持「官方直连 API + 纯本机插件」**：保留当前 DeepSeek 主通道与 OpenAI / Gemini 官方兼容实验入口，不引入订阅逆向桥接，不搭建自建中转服务器。
2. **本机模型（Ollama / LM Studio / MLX）保留为远期可选项**：仅当用户明确提出“涉密/完全离线论文必须使用 AI 导读”且已具备足够本机多模态算力时，再单独评估增加受限的本机 `http://127.0.0.1` OpenAI 兼容入口，而不作为默认路径。
3. **跨模型横向评测准入流程**：后续若确有需要对比 DeepSeek、OpenAI、Gemini（或本机模型）在同一批论文上的表现，必须按以下纪律执行：
   - **固定样本**：同一篇研究论文（Raissi 2019 期刊版 22 页）+ 一篇真实综述 PDF，使用相同 `0.3.0` v2 提示词与相同开关。
   - **明确预算授权**：每次真实付费测试前由用户单独确认目标服务商、模型、样本范围与预算上限，禁止未经授权自动调用。
   - **同一指标记录**：逐次记录插件版本、服务商/模型、提示词版本、页数、是否命中缓存、实际请求次数、服务端返回 token 用量、耗时与下述 8 项核查结果，并将结果回填至对比记录（不混入离线模拟数据）。

### 真实 API 质量复核检查表（授权实测专用）

2026-12-25 已按此表完成 [0.3.7 双样本对照及未测项记录](PG-004-note-quality-and-math-polish.md)，限 DeepSeek v3/v4 提示词，未作跨模型排名。

以下检查表供用户在单独授权付费实测时，对 **Raissi 2019（研究论文）** 与 **1 篇真实综述** 进行人工逐项核对（实测前先确认已走完离线回归测试）：

- [ ] **1. 题名与摘要学术翻译忠实度**：英文长句按中文学术表达自然分句分段；无删减与过度外推（如 Raissi 2019 不得将隐式 Runge–Kutta 局部格式精度外推为神经网络总误差保证）；关键术语首次双语标注（`中文术语（English Term, ABBR）`）；摘要译文不夹入正文评论。
- [ ] **2. 教学逻辑流与直觉机制**：导读按「研究问题 → 直观机制 → 贡献及原因 → 结构概览 → 阅读顺序 → 关键证据 → 局限与开放问题」展开；能否让读者讲清核心设计动机与组件衔接（综述样本：是否沿用作者实际分类维度，不强加分类）。
- [ ] **3. 证据分级与反例核查**：是否正确区分 `[作者主张]`、`[实验观测]`、`[AI 推断]`；Raissi 2019 是否联合附录识别非单调与高噪声失效反例（如表 A.1、表 A.4、表 B.8 中 10% 噪声下 $\lambda_2$ 误差 83.969%）；视觉看不清处是否如实明示而非编造。
- [ ] **4. 关键公式 LaTeX 与标准渲染**：行内变量/关系式（如 $u(t,x)$、$L^2$、$N_f$、$\lambda_1$）与独立方程是否统一输出标准 LaTeX；在预览窗与保存后的 Zotero 10 子笔记中均通过 KaTeX 正常渲染，且在 `reading` 中讲清变量含义、公式作用、成立条件与前后关系。
- [ ] **5. 组合/跨页公式与图表页码定位**：所有页码均为 PDF 物理页序（非期刊印刷页码）；Raissi 2019 式 (3)、(4) 均精确回跳第 3 页，式 (7) 与 (10) 分别回跳第 5、6 页；无正文引用误匹配或表号前缀碰撞；无法唯一核实项老实保留「待核对」。
- [ ] **6. 定量图表解读与去重纪律**：代表性图表（如 Raissi 图 1/2/4/5）写明读图方式（坐标轴、色标基准、对照条件）、可核实定量数值与支持结论的适用边界；阅读路线（`route`）与图表公式（`visuals`）职责分离，不重复大段数值。
- [ ] **7. 综述专属核验（真实综述样本）**：明确覆盖范围、时间跨度与纳入逻辑；`papers` 仅列出 2–4 篇在正文与参考文献中可相互核实的代表作并附原文短引 `anchor`，零编造引文/作者/页码；准确指出横向比较难点、争议与空白。
- [ ] **8. 成本、缓存、局部刷新与边界稳健性**：记录实际请求次数、服务端返回 token 用量与耗时；二次打开命中本地缓存（0 请求）；「离线重排」0 请求保留正确公式与锚点；手写区零代写，新建子笔记绝不覆盖旧笔记。

---

## 第二部分：公开分发准入评估与准备清单（阶段 5 · 第 2 项）

当前结论：**暂不公开分发**，先维持个人私有仓库与手动本机安装，待确有公开共享需求时逐项完成以下准入检查。

### 1. 来源、版权与开源许可核对

- **源码独立性**：活动源码 `src/` 全部 9 个文件（`bootstrap.js`、`window.xhtml`、`manifest.json` 及 `src/lib/` 下 6 个纯模块）均为独立编写，零第三方运行时依赖，不依赖 Better Notes 运行，亦未直接复制调研参考仓库（见 [MIGRATION.md](MIGRATION.md) 所列 5 个上游仓库）的源码。
- **视觉语言渊源与界限**：笔记排版视觉语言（完整中英文分行题名、三级标题、绿色元数据区、黄色摘要区、紫色术语表与手写区）沿用自社区 Better Notes PaperNote 衍生风格。公开分发前必须：
  1. 在仓库根目录明确选定并新增开源许可证文件（如 `LICENSE`，推荐 MIT 或与项目预期一致的宽松许可）。
  2. 在 `README.md` / 文档中补充致谢与边界说明：说明笔记视觉布局受社区 Better Notes PaperNote 衍生样式启发，同时澄清 PaperGuide 为独立重新实现的 Zotero 10 原生插件。
- **零私人数据与构建白名单核查**：
  - 构建脚本 [scripts/build.py](../scripts/build.py) 已强制按 9 文件白名单打包 XPI，并逐字节校验归档内容，天然排除 `archive/`、`dist/`、`.local/` 与本地测试数据。
  - 若未来将 Git 仓库由私有转为公开，须先审计全仓库历史提交与文档，确认不包含个人本地路径、私有备份、`archive/`、`dist/`、`.local/`、私人论文 PDF、完整配置、缓存或任何密钥；必要时以干净历史发布公开仓库。

### 2. 更新机制设计

- **历史个人版占位策略（0.3.5 及之前）**：此前 [src/manifest.json](../src/manifest.json) 中 `applications.zotero.update_url` 使用保留域名占位符 `https://paperguide.invalid/updates.json`（RFC 2606 `.invalid`），不发起外部更新检查。
- **0.3.6 起启用的原生自动更新方案**：
  - 采用 **GitHub Releases 托管正式版 `.xpi` + GitHub Pages（HTTPS）托管 `updates.json`** 的 Zotero 10 原生自托管更新机制，正式更新地址固定为 `https://zhangzhuorui5850.github.io/PaperGuide/updates.json`，示例格式见 [updates.json.example](updates.json.example)。
  - 清单生成与严格校验由 [scripts/update_manifest.py](../scripts/update_manifest.py) 实现（覆盖 `tests/update-manifest-test.py` 8 项单测）：直接读取已校验 `.xpi` 内的 `manifest.json`、校验标签与版本严格一致（`tag == "v" + version`）、计算实际 `update_hash`（`sha256:<64位十六进制摘要>`）、填写 `update_link` / `update_info_url` / `applications.zotero` 兼容范围，并支持与现有线上 `updates.json` 合并以保留历史兼容版本。
  - 发布工作流 [.github/workflows/release.yml](../.github/workflows/release.yml) 按以下失败安全顺序执行：跑完 `make build` → 核对标签与 XPI 版本 → 发布 `.xpi` 与 `SHA256SUMS.txt` 至 GitHub Releases → **从公开 Release 下载地址回下载 `.xpi` 并逐字节核对 SHA-256 及发行说明页面可访问** → 生成并校验 `pages-site/updates.json`（若线上已有清单则合并保留旧条目；遇异常状态码或损坏清单立即中止）→ 仅在上游全部成功后由独立 `deploy-pages` 任务原子部署至 GitHub Pages 并回查线上清单。任一前置步骤失败都不会触发部署，线上保留上次有效清单。
  - 同步将 [.github/workflows/checks.yml](../.github/workflows/checks.yml) 与 [.github/workflows/release.yml](../.github/workflows/release.yml) 升级至固定 commit SHA 的 Node 24 Actions（`actions/checkout` v7.0.1、`actions/upload-pages-artifact` v5.0.1、`actions/deploy-pages` v5.0.1）。
  - **插件 ID（已固定）**：保持 `paperguide@local.zotero` 不变，确保用户就地升级保留全部设置、密钥与缓存；`0.3.5` 及更早用户需手动安装一次 `0.3.6+` 即可在后续自动接收更新。

### 3. Zotero 10 版本兼容边界

[src/manifest.json](../src/manifest.json) 声明兼容范围为 `strict_min_version: "10.0"`、`strict_max_version: "10.*"`，当前实现直接依赖以下 Zotero 10 原生能力，不兼容 Zotero 6/7/8/9：

| Zotero 10 原生依赖 | 使用位置与职责 | 跨版本兼容注意事项 |
| --- | --- | --- |
| `Zotero.MenuManager`（`registerMenu` / `unregisterMenu`） | [src/bootstrap.js](../src/bootstrap.js) 注册条目右键与工具动态任务菜单 | 升级 Zotero 大版本时需复核菜单上下文与动态标题更新钩子。 |
| 笔记 Schema v9 数学节点（`data-schema-version="9"`、`<span class="math">`、`<pre class="math">`） | [src/lib/math.js](../src/lib/math.js)、[src/lib/render.js](../src/lib/render.js) | 若 Zotero 升级笔记 schema 版本，需重新验证数学节点序列化、编辑与复制。 |
| `Zotero.Attachments.importEmbeddedImage` | [src/bootstrap.js](../src/bootstrap.js) 将可选原图裁片写入 `data-attachment-key` 原生附件 | 需核对接口签名及随父笔记删除自动清理行为。 |
| 内置 `note-editor` KaTeX 0.16.22（`resource://zotero/note-editor/editor.html`） | [src/bootstrap.js](../src/bootstrap.js) 离屏离线渲染预览窗公式并按 CSSOM 仅提取 `@font-face` 与 `.katex` 规则 | 若未来 Zotero 变更 `note-editor` 资源路径或 KaTeX 全局导出，需回归验证并确保降级可读文本正常工作。 |
| `Zotero.HTTP.request` `cancellerReceiver` | [src/bootstrap.js](../src/bootstrap.js) 实现任务取消时中止在途请求 | 需回归验证中止回调触发及超时错误分类。 |
| `Zotero.ProgressWindow` 与 PDF 渲染 `annotationMode: 0` | [src/bootstrap.js](../src/bootstrap.js) 后台完成通知与无私人标注页图/裁片渲染 | 需验证渲染层始终排除 Zotero 独立批注，且通知不抢焦点。 |

### 4. 隐私透明与干净安装验收清单

公开分发前须完成并记录以下全部验收项：

- [x] **来源与许可**：根目录已新增 [MIT License](../LICENSE)；[README.md](../README.md) 已补充 PaperNote 视觉风格致谢与独立实现边界；构建脚本按 9 文件白名单打包且不含私有目录或个人数据。
- [ ] **仓库与元数据清洁**：若公开源码仓库，确认 Git 历史及全部文档无个人敏感路径、密钥、测试论文或未脱敏缓存；核对 `src/manifest.json` 的 `author`、插件 `id` 与正式 `update_url`。
- [x] **更新链路本地真机验证（0.3.6）**：已通过 [scripts/test_update.py](../scripts/test_update.py) 在隔离 Zotero `10.0.11` 实测原生 `AddonManager.findUpdates` + `install()` 全流程（发现 `0.3.6.1`、就地升级、逐字节保留 `settings.json`/`history.json`/`index.json`、拒绝篡改哈希 `ERROR_INCORRECT_HASH (-2)`、跳过不兼容 `11.0–11.*`、混合清单选中 `0.3.6.2` 升级并冷重启激活，以及真实未改动 `dist/PaperGuide-0.3.6-dev.xpi` 在默认 `checkUpdateSecurity=true` 下正常激活）。线上清单与公开包已核验。
- [ ] **隐私边界一致性复核**：逐条核对 [PRIVACY.md](../PRIVACY.md) 与代码实现一致（仅本地留存项、发送前确认弹窗、`annotationMode: 0`、群组库与保密标签拦截、`active-task.json` / `history.json` 白名单脱敏与一键清除）。
- [ ] **全新 Profile 干净安装测试**：在未装过 Better Notes 或旧版 PaperGuide 的全新 Zotero 10 配置目录安装正式 `.xpi`（非注入测试包），验证首次打开默认设置、仅本地建卡、输入 API Key、预览窗离线 KaTeX 渲染、新建子笔记与禁用/卸载清理。
- [ ] **跨平台验证**：除 macOS Zotero 10 外，如面向公开用户，至少补充 Windows（及按需 Linux）下路径分隔符、预览窗口缩放、字体与中文字体断行、以及 `updates.json` 升级流程的干净安装核验。
- [ ] **升级与回滚验证**：实测从前一版本升级不丢失用户设置、不破坏旧缓存离线重排、不改动已有手写子笔记，且回装旧版 XPI 可安全恢复。

---

## 决策摘要与验收清单

### 阶段决策

1. **架构路线**：当前阶段继续采用「官方直连 API + 纯本机 Zotero 10 插件」，拒绝订阅逆向桥接与自建中转服务器；本机多模态模型仅在存在明确完全离线需求时再立项评估。
2. **质量评测纪律**：绝不编造未经实测的横向模型分数；真实付费 API 对比须按「单篇固定样本 + 明确预算授权 + 上述 8 项检查表」执行。
3. **分发节奏**：在完成开源许可、正式 ID/更新地址拍板、跨平台干净安装与隐私审计前，维持个人私有版定位与 `.invalid` 更新占位符。

### 总验收清单（阶段 5）

- [x] 完成四类模型接入路径的客观对比（导读与公式视觉质量、单篇成本、隐私边界、维护与合规负担）与阶段推荐结论，并诚实标注实测覆盖边界。
- [x] 建立可直接勾选执行的 8 项真实 API 质量复核检查表（覆盖 Raissi 2019 与真实综述）。
- [x] 完成面向用户的透明隐私与数据边界说明文档 [PRIVACY.md](../PRIVACY.md)。
- [x] 完成公开分发用 Zotero 10 `updates.json` 示例模板 [updates.json.example](updates.json.example)（JSON 校验通过）。
- [ ] （待用户授权后按需执行）使用真实付费 API 按 8 项检查表完成 Raissi 2019 与 1 篇真实综述的 `0.3.0` 质量复核（及按需跨模型对照）。
- [ ] （待明确决定公开分发后执行）完成公开分发准入清单全部勾选项（许可、ID、更新链路、跨平台干净安装）。

## 变更记录

| 日期 | 状态 | 依据与决定 |
| --- | --- | --- |
| 2026-12-20 | 评估中（阶段 5 · P3） | 登记 PG-003，基于 `0.3.0` 基线完成 4 类模型接入架构客观对比、8 项真实 API 质量复核检查表与公开分发准入清单；同步建立 [PRIVACY.md](../PRIVACY.md) 与 [updates.json.example](updates.json.example)。当前保持个人私有版定位，未发起付费 API 测试，未启用公开自动更新。 |
| 2026-12-21 | 仓库已公开（MIT） | 用户已将 GitHub 仓库设为公开，选定并新增根目录 [MIT License](../LICENSE)，同步在 [README.md](../README.md) 补充致谢与独立实现说明。自动更新仍暂未启用，待正式发布首个公开 Release 时按需启用。 |
| 2026-12-25 | 0.3.5 已发布 | `main` 与 `v0.3.5` 对应提交 `a4220f8`。[分支检查](https://github.com/ZhangZhuorui5850/PaperGuide/actions/runs/51773914373)和[标签发布](https://github.com/ZhangZhuorui5850/PaperGuide/actions/runs/51773916438)通过。回下载校验见 [PG-007](PG-007-icon.md)。 |
| 2026-12-25 | 0.3.6 原生自动更新本地完成 | 实现 `src/manifest.json` `0.3.6` 与 GitHub Pages `update_url`、[scripts/update_manifest.py](../scripts/update_manifest.py)、[tests/update-manifest-test.py](../tests/update-manifest-test.py)、[scripts/test_update.py](../scripts/test_update.py) 及失败安全发布/Pages 部署工作流，更新 [PRIVACY.md](../PRIVACY.md)。通过全套离线回归（`make build`，SHA-256 `d4b7032790254b1ade19b342c5744cefd5c80a2a1bc74b8b270b5e6e5af98b43`）与隔离 Zotero `10.0.11` 3 阶段真机升级验证。未推送/打标签，日常 Zotero 因锁屏待解锁安装。 |

## 2026-12-25 · 0.3.6 自动更新开发与交接

### 已完成（本地代码、测试与隔离真机升级验证）

- [x] 保持插件 ID（`paperguide@local.zotero`）与现有设置/缓存完全兼容，[src/manifest.json](../src/manifest.json) 升级为 `0.3.6` 并配置 `https://zhangzhuorui5850.github.io/PaperGuide/updates.json`；[PRIVACY.md](../PRIVACY.md) 补充第三节说明更新检查访问的 GitHub Pages / Releases 端点、零敏感数据边界与关闭方式。
- [x] 新增 [scripts/update_manifest.py](../scripts/update_manifest.py)（含 `check-xpi` / `generate` / `verify`）与 [tests/update-manifest-test.py](../tests/update-manifest-test.py)（8 项单测）；[.github/workflows/checks.yml](../.github/workflows/checks.yml) 增加 `updates.json` 演练校验；[.github/workflows/release.yml](../.github/workflows/release.yml) 核对标签与 XPI 版本一致、回下载已发布 Release XPI 逐字节校验 SHA-256 后再生成并部署 `pages-site/updates.json`（任何失败均保留上次有效清单），并全部升级至 Node 24 固定 SHA Actions。
- [x] 在隔离 Zotero `10.0.11`（[scripts/test_update.py](../scripts/test_update.py)，无测试标签、无外部网络、无测试注入包）完成 3 阶段真机验证（日志见本地 `.local/update-trial-qip1kqm1/status.txt`）：
  - Phase 1：`0.3.6` → 发现并就地升级 `0.3.6.1`（`releaseNotesURI` 准确、`settings.json`/`history.json`/`index.json` 逐字节保留）→ 拒绝错误 SHA-256（`ERROR_INCORRECT_HASH = -2`，维持 `0.3.6.1`）→ 跳过不兼容 Zotero `11.0–11.*`（`onNoUpdateAvailable`）→ 混合清单正确选择兼容 `0.3.6.2` 升级并保留全部用户文件。
  - Phase 2：冷重启后 `0.3.6.2` 保持 `active=true`，工具菜单 `PaperGuide` 注册正常，原有设置完好。
  - Phase 3：全新隔离库在默认 `extensions.checkUpdateSecurity = true` 下安装未修改 `dist/PaperGuide-0.3.6-dev.xpi`，实测 `version=0.3.6 active=true appDisabled=false updateURL=https://zhangzhuorui5850.github.io/PaperGuide/updates.json menuLabel=PaperGuide`。
- [x] 已备份日常 Zotero 当前 `0.3.5` XPI（`31306b260423cab5a74eac09cb8258715436e12a21a6c882c77306aefc26af9d`）、`extensions.json` 与 `settings.json` 至 `.local/backup-0.3.5-pre-0.3.6/`；日常库无活动任务，当前未改动仍为 `0.3.5`。

### 2026-12-25 发布验收

- [x] 首次推送后工作流未启动。Ruby Psych 复现 release.yml 第 168 行 Python heredoc 缩进错误。修复提交 `5a1b0b0` 增加 YAML 解析检查，重新运行 [发布流程](https://github.com/ZhangZhuorui5850/PaperGuide/actions/runs/51784137016)，保留标签 `v0.3.6` 指向 `0cec5d9`。Release 与 Pages 均通过，公网回下载 XPI 与本地包一致，verify 校验 [更新清单](https://zhangzhuorui5850.github.io/PaperGuide/updates.json) 通过。
- [x] 退出后替换 XPI 并重启仍显示旧版，经插件管理器重新安装后显示 0.3.6、启用。扩展索引版本和更新地址正确，7 个用户 JSON 文件哈希不变。
- [x] 0.3.6 首次验收时辅助功能读取超时。后续工具与条目菜单见 [PG-007](PG-007-icon.md)，公网跨版本升级见下方 0.3.25 验收。


## 2026-12-26 标签发布与自动更新

**复现与原因**　推送 `v0.3.17` 和 `v0.3.25` 后，Release 均已生成，Pages 部署被拒，已安装用户无法通过更新清单发现新版。[首次 0.3.25 部署](https://github.com/ZhangZhuorui5850/PaperGuide/actions/runs/52052096856/attempts/1) 报告标签被环境规则拒绝。即使标签和 main 指向同一提交，GitHub 仍按触发来源分别匹配规则。原环境仅允许 main 分支。

**已实施**　保留 github-pages 环境的分支 main 规则，单独增加标签 `v*`，不开放其他来源。发布流程改动在 `d3e1fc3`，详见[标签发布与恢复](DEVELOPMENT.md#标签发布与恢复)。禁止用后续 main 的内容替换同名旧版 XPI。若来源或哈希不符则停止。发布工作流串行运行，避免两次同时生成清单造成历史条目丢失。

**已验证**

- [x] [标签任务重跑](https://github.com/ZhangZhuorui5850/PaperGuide/actions/runs/52052096856/attempts/2) 仅重试失败的部署，无需移动标签。公网 [更新清单](https://zhangzhuorui5850.github.io/PaperGuide/updates.json) 保留 0.3.6 和 0.3.17，新增 0.3.25。回下载 [Release](https://github.com/ZhangZhuorui5850/PaperGuide/releases/tag/v0.3.25) 的 XPI 与校验文件，和本地构建以及更新清单的 SHA-256 一致，见[变更记录](../CHANGELOG.md)。
- [x] 隔离 Zotero 10.0.11 启用原生更新安全检查，从公开的 0.3.17 XPI 实际发现并安装 0.3.25。测试设置、历史和索引逐字节保留。冷启动后版本和启用状态正确、工具菜单存在，安装文件与公网包一致。验证材料在本机忽略目录 `.local/release-0325/`。
- [x] [主线检查](https://github.com/ZhangZhuorui5850/PaperGuide/actions/runs/52053137035) 和本地 `make build` 通过。新增临时 Git 仓库回归，验证标签和手动入口，拦截未合入主线、版本不符、标签缺失或更改、非法标签与非主线分支。
- [x] [从 main 手动运行新流程](https://github.com/ZhangZhuorui5850/PaperGuide/actions/runs/52053137650) 选取原标签提交 `77ffd25`，构建、核验已有附件和部署均通过，两个附件更新时间未变。原标签保留原工作流，未为测试另发版本。下个正式版本可直接验证新流程的首次标签发布。
