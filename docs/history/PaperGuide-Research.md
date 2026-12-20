# 开源插件与订阅接入调研

**PaperGuide 研究附录 · 2026-12-19 · 源码静态审阅**　[返回需求与设计](PaperGuide-Design.md)

## 01　结论与选择

最值得先试的是 **LLM for Zotero v3.9.24 的自定义 Skill**。它已经做了全文分块、可追溯引用、图像工具、原生笔记、Codex 和 Antigravity 接入。只想改善导读内容时，先投入一份技能说明和几篇测试文献就够了。你的需求还包括每页图文可核验、禁止带入批注、保留两套固定版式、断点续用和换机。建议用一个小型独立 XPI 管这些规则，先把模型调用设计为可替换部分。

| 路线 | 得到什么 | 需要承担什么 | 建议 |
|---|---|---|---|
| 只用 LLM 的 Skill | 最快评估讲解、追问、读图和已有订阅 | 工具由代理调度，逐页范围和版式要检查 | 先做对照组 |
| LLM + PaperGuide 导入器 | 现有代理生成结构化结果，本地校验、定位、排版 | 需要导入或桥接，缺发送记录的结果只能标为外部导读 | 若日常能接受一次导入，这是最小可用方案 |
| 独立 PaperGuide + 直接 API | 单篇操作，明确发送内容、批次、失败和成本 | 自己实现页面、校验、进度、请求和测试 | 推荐主线，先完成一条可靠链路 |
| 分叉 LLM | 复用完整代理和用户界面 | 合并上游变更、审查大量权限、兼容性及许可负担 | 仅在要维护通用聊天产品时重评 |
| 纯 Better Notes / 自建服务器 | 沿用旧入口 / 多设备统一调度 | 模板仍承载任务状态 / 新增运维和论文传输 | 首版均不依赖 |

本次读取五个上游仓库，按提交锁定下方源码链接。LLM 的标签已核对到[公开发行页](https://github.com/yilewang/llm-for-zotero/releases/tag/v3.9.24)。没有运行第三方插件、验证发布包与源码逐字一致、登录订阅账户或上传论文。下文区分源码事实、设计推论和待实测内容。

## 02　沿一次 LLM for Zotero 请求追源码

### 2.1　最轻量的入口是 Skill

[技能说明](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/README.md#L415-L450)给出独立窗口的 Skills → New skill。普通聊天不应用这套规则，Agent 模式下可显式选择技能。[技能目录](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/agent/skills/nativeSkillPaths.ts#L40-L61)把旧目录与当前按配置区分的 .agents/skills 分开，[Codex 投影](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/agent/skills/codexSkillProjection.ts#L10-L22)会为带运行时标记的技能生成专用内容。实际配置优先走界面，避免沿用 README 里的旧路径。

[写笔记技能](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/agent/skills/write-note.md#L1-L25)已经区分原样保存和新写。建议新建独立 PaperGuide 试验技能，明确选论文或综述，只输出数据，禁用自动写入。技能能控制语气，无法单独保证请求范围。未在审阅入口找到承诺长期兼容的第三方接口，可以传入逐页图文并取回每批发送凭据。接入前仍需问上游或做接口测试。

### 2.2　“全文”至少有三个不同含义

| 观察层 | 实现与证据 | 对 PaperGuide 的意义 |
|---|---|---|
| 读到哪些文字 | [paperRead 工具定义](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/agent/tools/read/paperRead.ts#L3150-L3191)区分 overview、outline、targeted、full、figures、visual、capture。full 的单位是可提取文本块 | 检索适合追问，缺文字层的图页要另记 |
| 宿主拿到了什么 | [直接读取分支](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/agent/tools/read/paperRead.ts#L3723-L3788)用 chunks.length 累加 processed 和 total，保存引用、指纹与状态。另有分批分析路径 | 可借鉴覆盖记录，不能从这两个计数推断每页图像都发送了 |
| 当前模型实际能看到什么 | [fullReadModelView](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/agent/tools/read/fullReadModelView.ts#L31-L88)按 roomTokens 依次放入摘要和证据，其余可通过 context_read 分页读取 | 整篇已存、本轮可见、每批成功、模型理解需要分开描述 |
| 多篇摘要 | [paperDigest](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/agent/tools/read/paperDigest.ts#L775-L788)面向多篇，[超限取样](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/agent/tools/read/paperRead.ts#L551-L580)会明确 partial | 单篇论文和单篇综述均不走多篇摘要 |

这是最重要的源码发现。即便显示所有文字块处理完毕，图中坐标、表头单位或公式上下标仍需单独检验。反过来，逐页发送成功也不能证明模型正确理解。

### 2.3　图片限制取决于入口

- [显式页码工具](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/agent/tools/read/pdfPageRenderer.ts#L26-L37)对命名页列表每次取前 12 页。22 页可以分多次访问，不能据此给整个插件下 12 页上限的结论。
- [整篇渲染函数](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/agent/services/pdfPageService.ts#L1609-L1666)接受 maxPages，默认 200，逐页导航、截图、保存 PNG，取不到字节时跳过该页。返回对象保留 pageIndex。默认值只约束这个函数。
- [重试分支](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/modules/contextPanel/chat.ts#L6413-L6429)在特定 vision 条件下调用[重建图片列表](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/modules/contextPanel/chat.ts#L6266-L6291)，使用[上限常量 50](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/modules/contextPanel/constants.ts#L38-L42)，已有图片占用名额。不能将它套到所有首次发送、原生 PDF 或代理路径。
- [首次文件路由](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/modules/contextPanel/setupHandlers/controllers/pdfPaperModelInputController.ts#L126-L201)检查 native 和 local_path，核对解析到的文件数。[原件传输策略](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/agent/context/rawPdfTransportPolicy.ts#L1-L7)要求运行时按本轮路径读取，失败必须报告。完整文件数与逐页提交数属于不同指标。
- [图表缓存](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/agent/services/pdfFigureExtractionService.ts#L470-L506)核验 PDF 内容散列及清单版本。[裁切路径](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/agent/services/pdfPageService.ts#L1688-L1737)中有 pdftoppm 参数构造。值得借鉴原图版本校验，避免默认依赖外部二进制。[MinerU 设置](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/README.md#L745-L767)说明开启后会把新增附件送去解析。单篇主动授权场景下，试验时保持关闭。

**直接影响**　在第 13、51、201 页放不同的合成图形标记，再故意让一页渲染失败。分别观察模型输入清单、界面提示和最终笔记。只看回答是否流畅，无法判断走了哪条路径。

### 2.4　订阅代理和访问范围

[Codex 设置](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/README.md#L518-L557)推荐 App Server。[原生附件策略](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/modules/contextPanel/codexAppServerAttachmentPolicy.ts#L1-L51)会拦普通固定 PDF 和二进制，豁免部分插件生成附件和图片。另看[客户端发起回合](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/codexAppServer/nativeClient.ts#L3757-L3784)和[权限探测](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/codexAppServer/permissionProfiles.ts#L158-L194)。不能把任意本地 PDF 路径视作模型原生 PDF 输入。

[Antigravity 进程](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/antigravity/agyProcess.ts#L183-L208)通过 agy acp 启动。[输入声明](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/antigravity/runtime.ts#L136-L145)支持图像块，PDF 和其他文件走工具读取，[图片编码](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/antigravity/promptInput.ts#L48-L78)说明了传递方式。[免逐次确认的读取判断](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/antigravity/runtime.ts#L612-L644)及[调用处](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/antigravity/runtime.ts#L819-L843)包含 Zotero 数据目录。[库工具](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/agent/tools/read/libraryRead.ts#L90-L121)也提供笔记和批注能力。以上是可访问范围，无法据此断言已经外传。对“只读当前论文”的要求，必须测试隔离，单靠提示词不够。

### 2.5　写回、恢复与同步

[写入工具](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/agent/tools/write/noteWrite.ts#L342-L368)准备清洗后的内容，[创建服务](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/agent/services/noteCreation.ts#L800-L889)处理预留笔记标识和父条目，[恢复判定](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/agent/services/noteCreation.ts#L75-L112)处理已有笔记状态。最值得复用的思想是记住写入意图，超时后先查询是否已写入。首版只新建子笔记，模型没有写入权。

[同步开关](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/src/services/sync/syncEngine.ts#L205-L220)把 API Key 同步作为单独选择。PaperGuide 的第一版更简单，只导出无密钥、无个人路径的规则包。已有笔记走 [Zotero 数据同步](https://www.zotero.org/support/sync)，附件同步另行配置。

## 03　其他项目可以复用到什么程度

| 代码与版本 | 可利用的具体实现 | 集成方式和边界 |
|---|---|---|
| [LLM for Zotero 3.9.24](https://github.com/yilewang/llm-for-zotero/blob/1419ce62c9817300a48f20faffadf71718236d11/package.json#L1-L30) | Skill、分块回执、图表索引、Codex 与 ACP 会话、写入恢复 | 直接用成品做对照和自由追问。独立插件只交换经过验证的数据，不调用未承诺稳定的内部对象 |
| [Zotero MCP 1.8.0](https://github.com/cookjohn/zotero-mcp/blob/d123dce72cb3229b5b9b4ba145f48f2711af3319/zotero-mcp-plugin/package.json#L1-L14) | [索引完整性检测](https://github.com/cookjohn/zotero-mcp/blob/d123dce72cb3229b5b9b4ba145f48f2711af3319/zotero-mcp-plugin/src/modules/pdfTextExtraction.ts#L40-L65)、[中英文文本源选择](https://github.com/cookjohn/zotero-mcp/blob/d123dce72cb3229b5b9b4ba145f48f2711af3319/zotero-mcp-plugin/src/modules/pdfSourceSelection.ts#L1-L99)、[测试](https://github.com/cookjohn/zotero-mcp/blob/d123dce72cb3229b5b9b4ba145f48f2711af3319/zotero-mcp-plugin/test/pdfSourceSelection.test.ts#L1-L40) | MIT 纯函数和测试是最适合直接移植的候选。保留声明，增加逐页对应校验。全局缓存仅作质量检查，不能替代页面映射 |
| 同一 MCP 插件 | [注册函数](https://github.com/cookjohn/zotero-mcp/blob/d123dce72cb3229b5b9b4ba145f48f2711af3319/zotero-mcp-plugin/src/addon.ts#L54-L76)和[工具注册协议](https://github.com/cookjohn/zotero-mcp/blob/d123dce72cb3229b5b9b4ba145f48f2711af3319/README.md#L328-L360) | 以后可直接注册只读的任务状态工具，无需新开服务。现有服务还可能暴露其他工具，首版默认关闭桥接 |
| [Better Notes 3.4.0-beta.3](https://github.com/windingwind/zotero-better-notes/blob/6dbffa145e894d14ad10e50d28619207ae1a1285/package.json#L1-L25) | [原生笔记创建](https://github.com/windingwind/zotero-better-notes/blob/6dbffa145e894d14ad10e50d28619207ae1a1285/src/modules/createNote.ts#L106-L142)、[动态模板执行](https://github.com/windingwind/zotero-better-notes/blob/6dbffa145e894d14ad10e50d28619207ae1a1285/src/modules/template/api.ts#L13-L109) | 继续使用已装 3.3.6 的编辑和组织体验。独立生成原生笔记，避免在模板中执行网络代码。上游 beta 需与本机区分 |
| [PapersGPT 0.0.16](https://github.com/papersgpt/papersgpt-for-zotero/blob/a2da5b7b4606afe585fde1e0ee864824c0eba136/package.json#L1-L25) | [文本与位置](https://github.com/papersgpt/papersgpt-for-zotero/blob/a2da5b7b4606afe585fde1e0ee864824c0eba136/src/modules/Meet/Zotero.ts#L187-L214)、[getRelatedText](https://github.com/papersgpt/papersgpt-for-zotero/blob/a2da5b7b4606afe585fde1e0ee864824c0eba136/src/modules/Meet/Zotero.ts#L318-L349) 的非本地分支缓存后做相似检索 | 适合追问具体段落。该分支不证明每页都进入当前请求，也不能概括项目全部功能 |
| [Zotero GPT 0.2.8](https://github.com/MuiseDestiny/zotero-gpt/blob/b6dd5c18af28b84a34e04b1f6b973cd840669a43/package.json#L1-L25) | [PDF 文字项](https://github.com/MuiseDestiny/zotero-gpt/blob/b6dd5c18af28b84a34e04b1f6b973cd840669a43/src/modules/Meet/Zotero.ts#L181-L210)、[检索调用](https://github.com/MuiseDestiny/zotero-gpt/blob/b6dd5c18af28b84a34e04b1f6b973cd840669a43/src/modules/Meet/Zotero.ts#L374-L399) | 借鉴选段到原文的交互，首版无需引入向量索引 |
| [Mozilla PDF.js](https://github.com/mozilla/pdf.js) | 解析、文本坐标、页面绘制和裁切 | 首选验证独立 worker 的可打包性。与 Zotero 内置阅读器隔离，避免抓取带用户高亮的界面 |

**许可处理**　[MCP 许可](https://github.com/cookjohn/zotero-mcp/blob/d123dce72cb3229b5b9b4ba145f48f2711af3319/LICENSE#L1-L21)为 MIT，PDF.js 标注 Apache-2.0。LLM、Better Notes、PapersGPT 和 Zotero GPT 的包元数据标注 AGPL-3.0-or-later。独立实现先参考行为与接口，记录所有引入文件、版本和许可证。计划复制或分发相关代码时逐项核对[许可正文](https://www.gnu.org/licenses/agpl-3.0.html)和所含依赖。[PaperNote 社区帖](https://github.com/windingwind/zotero-better-notes/discussions/771)单独核对授权，个人迁移与公开分发分开处理。未做法律审查。

## 04　订阅和 API 怎么选

| 途径 | 可以确认 | 对你的建议 |
|---|---|---|
| ChatGPT 订阅 → Codex | [套餐说明](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan)与 [App Server](https://developers.openai.com/codex/app-server/) 提供账号与客户端路径。额度取决于账户 | 先在 LLM 里评估答疑。PaperGuide 只在确认运行权限、套餐适用、图片输入和输出格式后增加实验适配器。不能保证固定次数或每篇零成本 |
| OpenAI API | [独立账单](https://help.openai.com/en/articles/8156019)，[视觉模型接收 PDF 时可用文字和页图](https://developers.openai.com/api/docs/guides/pdf-files) | 已有合适 API 账户才启用。手工 ChatGPT 上传还受[产品和文件处理方式](https://help.openai.com/en/articles/8555545-uploading-files-audio-and-videos-to-chatgpt)影响 |
| Google AI 订阅 → 开发者权益 → Gemini API | [官方权益](https://developers.google.com/profile/help/benefits?hl=en)列 Google AI Pro 每月 10 美元、Ultra 5x 为 40 美元、Ultra 20x 为 100 美元的开发者额度，符合条件可用于 Gemini API | 优先查看[权益页](https://me.developers.google.com/)，核对地区、方案、领取状态和绑定项目的 Cloud Billing 账号。属于共享抵扣，不能按未使用全额预估 |
| Google AI 订阅 → Antigravity | [ACP](https://antigravity.google/docs/ide/extensions/acp/)和 [CLI 额度](https://antigravity.google/docs/cli/credits/)是另一条接入路径，[额外点数](https://support.google.com/googleone/answer/17103110?hl=en)有独立规则 | 先试官方客户端。电脑可见 Antigravity.app，当前 shell 未找到 agy，尚不能断定 CLI 完全不可用 |
| Gemini API | [文档理解](https://ai.google.dev/gemini-api/docs/document-processing)支持图表、表格和长 PDF。[API 结算](https://ai.google.dev/gemini-api/docs/billing)按项目管理 | 首期与 DeepSeek 做同一输入对比。原生 PDF 单列实验，不能当作清除批注后的逐页模式 |
| DeepSeek API | [视觉输入](https://api-docs.deepseek.com/zh-cn/guides/vision/)支持 deepseek-flash、内联图像与 48 MiB 请求体限制 | 延用现有成功样例做基线，保留清晰度与请求大小检查。无需为了换模型重做模板 |

**预付账户的细节很关键。** [Google 结算 FAQ](https://developers.google.com/profile/help/faq?hl=en)说明，Prepay 可能需要先有正余额，适用的 Cloud credits 优先消耗。余额归零时可能暂停抵扣。不要为了测试而自动绑卡、开通充值或切换结算方式。当前可见 codex 命令，未读取任何登录信息，无法确认实际套餐或余量。

**费用示例**　按[本次核对的 DeepSeek 价表](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)，假设一次合计图文未命中输入 50,000 tokens、计费输出 4,000，空闲时段约 ¥0.066，高峰约 ¥0.132。公式为各类 tokens × 对应每百万单价 ÷ 1,000,000 后求和。这个例子不代表 Raissi 实际消费。分批汇总、重看小图与重试都会产生额外用量。Google 和 OpenAI 的价格、额度和付费方式独立显示。

## 05　对 Gemini 审计的复核

| 旧方案 | 核对与取舍 |
|---|---|
| 彻底替换模板 | 现有双语标题、元数据、暖色摘要、AI 和手写分区都值得留。两份模板重复流程和配置绝对路径值得移走 |
| 缓存与费用 | 本地 work/patched 第 9–11、70–105、160–190 行显示，允许保存的部分结果下次可能过不了 valid，勾选管理密钥也能继续走生成流程。属于可能额外调用的路径，未证实重复扣费 |
| PDF 处理 | work/compact.swift 已检查锁定与复制权限，按页绘制。work/patched 第 46–52 行以 40 页、约 34 MB、21 万字符分批。保留保护思路，改按最终序列化字节和具体模型预算规划 |
| 页码校准 | 采用目录与图题索引，水印只能辅助。标题在上一页底部、例子在下一页时，数字合法仍会误跳。必须根据引用对象类型校验 |
| 工期和“清理” | 800 行无法作为跨平台、权限、缓存、原生写回和回归测试的可靠预算。先验证三个高风险点再估时。旧缓存、模板与生成笔记保留到迁移验收后 |

## 06　先试现成方案的停止条件

1. 使用隔离测试库和自制文档，关闭自动解析、额外检索、自动写入及不必要工具。先测试单篇普通论文，再用综述。未确认隔离前只交给代理公开或合成资料。
2. 在 LLM 独立窗口创建测试 Skill，显式调用。选同一份可比输入，记录具体版本、运行时、授权、文本回执、图像页集合、是否启用工具、耗时和账单。无法取得的记录写“未知”。
3. 测试节标题跨页、无文字图页、批注标记、51 页长文和重开后的重复调用。独立检查写回能否维持完整标题和原有手写内容。单次盲评不能用来宣布模型优劣。
4. 如果现成工具能稳定满足隔离、覆盖、定位、排版、重开无重复收费五项，停止独立开发。只缺排版时只做本地导入器。缺发送证明或权限约束时才进入完整插件主线。

**供对照的 Skill 正文**　以下是试验指令，可直接粘贴到新技能的说明区。规则本身无法代替权限隔离。

> 只处理本轮指明的一份论文，禁止搜索其他条目、读取笔记或批注、联网补资料和写入。先列明实际可获得的全文文字范围及页面图像范围。无法确认时标未知。按照论文或综述类型，给出完整中文题名和摘要翻译、定位、值得关注之处或分类依据、关键术语、阅读顺序、图表公式解读和未作答的问题。每个定位给出原文短引与对象编号，区分章节起点与算例位置。禁止替读者写创新性评价、不足和个人总结。综述仅推荐文中能查到的原始文献。若权限或证据不足，说明缺口并停止相关步骤。

**研究局限**　版本快照反映这些代码路径的能力。模型质量、操作系统兼容性、订阅适用性、附件实际上传内容和 API 账单仍需独立验收。没有把源码中的可选能力当成你的账户已开通的功能。


### 源码版本索引

- [windingwind/zotero-better-notes · 6dbffa145e89](https://github.com/windingwind/zotero-better-notes/tree/6dbffa145e894d14ad10e50d28619207ae1a1285)
- [yilewang/llm-for-zotero · 1419ce62c981](https://github.com/yilewang/llm-for-zotero/tree/1419ce62c9817300a48f20faffadf71718236d11)
- [cookjohn/zotero-mcp · d123dce72cb3](https://github.com/cookjohn/zotero-mcp/tree/d123dce72cb3229b5b9b4ba145f48f2711af3319)
- [papersgpt/papersgpt-for-zotero · a2da5b7b4606](https://github.com/papersgpt/papersgpt-for-zotero/tree/a2da5b7b4606afe585fde1e0ee864824c0eba136)
- [MuiseDestiny/zotero-gpt · b6dd5c18af28](https://github.com/MuiseDestiny/zotero-gpt/tree/b6dd5c18af28b84a34e04b1f6b973cd840669a43)
