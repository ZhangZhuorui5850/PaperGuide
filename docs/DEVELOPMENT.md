# 开发与验证

当前是原生 JavaScript + XHTML 的 Zotero 10 插件，无第三方运行依赖，发布包按白名单包含 18 个文件（`bootstrap.js`、`window.xhtml`、`manifest.json`、`icons/` 下 8 张 PNG 及 `lib/` 下 7 个纯模块）。没有单独服务器，无需运行旧 Swift 工具或安装其他 AI 插件。早期设计稿包含未采用的技术选型。

## 代码导航

| 文件或符号 | 职责 |
|---|---|
| src/manifest.json | ID（`paperguide@local.zotero`）、版本（`0.3.25`）、Zotero 10 兼容范围与 GitHub Pages 原生更新清单地址（`https://zhangzhuorui5850.github.io/PaperGuide/updates.json`） |
| src/window.xhtml | 预览窗口（含离线 KaTeX 样式）、任务中心栏（`#taskBar` / 非模态 `#confirmBox` / `#queueBox`）、本地历史面板（`#historyBox`）、设置表单、动态提示词迁移提示条、离线重排与分模块刷新控件 |
| src/lib/anchors.js | 组合/跨页/附录公式编号解析、正文引用与图表前缀防碰撞、多目标取证、离线重验（`PG_Anchors`） |
| src/lib/math.js | HTML 转义防 XSS、`$...$`/`$$...$$`/`\(...\)`/`\[...\]` 解析与扩大化 Zotero 10 原生数学节点（`<span class="math">` / `<pre class="math">`）、货币/URL/蛇形变量保护、可读降级、中英文空格（`PG_Math`） |
| src/lib/prompts.js | v6 默认提示词（含标准 LaTeX 公式规则）、配置校验（含 `任务历史`/`历史保留条数`）、向下兼容旧设置、按历史默认分区迁移并保留自定义文本、分模块刷新提示词（`PG_Prompts`） |
| src/lib/parse.js | 宽松 JSON 归一化、动态结构与 `bbox` 校验、路线/图表去重、分模块合并、v2 缓存升级（`PG_Parse`） |
| src/lib/render.js | 笔记排版（逐图计算域比对、逐项短引及数值检查、按页文复核百分误差表、精选或完整展示、证据分层、论文方法与证据优先、综述范围优先、技术信息置底、多目标页码链接、块级公式防 `<p><pre>` 嵌套、动态结构、可选裁片、紧凑手写区）与 schema v9 包装（`PG_Render`） |
| src/lib/tasks.js | 单任务状态机、多论文串行队列、取消与迟到响应隔离、无 `%`/ETA 诚实进度格式化、无敏感字段快照与本地历史白名单/裁剪、通知文案与异常中断恢复（`PG_Tasks`） |
| src/lib/pdf-preview.js | `zotero://open-pdf/...` 链接解析、图/表/公式/阅读路线锚点识别、单页图注匹配、内存 LRU 预览缓存、方案 A 点击分类与亮/暗色轻弹窗样式（`PG_PdfPreview`） |
| src/bootstrap.js | 模块加载、预览窗离屏 `note-editor` KaTeX 离线渲染器、PG-010 笔记编辑器样式挂载与 PG-011 双端本地 PDF 轻弹窗预览桥接、动态任务/队列菜单、关窗三选一与退出分离、`Zotero.ProgressWindow` 后台通知、`history.json` 串行读写、原生 `cancellerReceiver` 中止、逐图独立缓存与发送确认、PDF 解析与无标注原图裁切、后台运行器、缓存索引、原生嵌入式图片保存 |

## 数据流与约束

1. 选择父条目和附件，先生成本地预览。设置文件位于配置目录 `PaperGuide/settings.json`，JSON 的 `raw` 字段是分区文本。模型密钥由本机登录管理器保存。
2. `CACHE_VERSION = 2` 用库、条目、附件指纹、题摘、笔记类型、模型、服务、实际提示词、温度、思考设置、论文结构与协议等计算摘要，同时维护轻量索引 `index.json` 供「离线重排」快速定位本地记录。修改默认提示词不会自动覆盖旧用户设置，打开设置页可一键无损迁移。
3. 全文模式读取 PDF 文字和页面图像，检查文件版本与复制权限。在 36 页、估算 32,000,000 字节、180,000 字符任一分批阈值处切分（插件本地阈值，不代表服务商限制）。超大单页停止。
4. 确认后单批直接生成，多批先逐页提取证据，再汇总证据文本。仅摘要模式不生成全文定位。禁止将个人笔记和独立批注加入模型输入；原图裁片使用 `annotationMode: 0` 排除私人标注。
5. 结构约定含 `paperType`、`title`、`abstract`、`focus`、`mechanism`、`structure`、`features`、`terms`、`route`、`visuals`、`papers`、`questions`、`limits`。模型文本永不作为可信 HTML 渲染。
6. `anchors.js` 始终保留原始短引 `anchor`，以本地原文匹配重建单页/多页 `targets`。旧 v1 缓存若缺原始短引，离线重排明确提示缺失，绝不凭空补链。
7. 结果为摘要命名的 `.json`（含 `pageTexts` 供离线重验，不含裁片 base64），索引为 `index.json`，批次证据为 `.part`，解析失败恢复为 `.pending`，运行中非敏感任务元数据快照为 `active-task.json`（不含密钥/正文/页图/完整请求体，正常结束后删除），可关闭/可清除的本地历史为 `history.json`（严格白名单非敏感元数据，默认 30 条 / 30 天），临时图像在 `job-` 目录，结束时清理并在下次启动自动清扫孤立残留。均留在用户配置目录，避免提交或复制到问题报告。
8. 预览窗口通过离屏 XUL `<iframe type="content" src="resource://zotero/note-editor/editor.html">` 离线调用 Zotero 10 内置 KaTeX 0.16.22，并通过 CSSOM 仅提取 `@font-face` 与 `.katex` 规则（严禁直接 `<link>` `editor.css`）。保存子笔记时自动包装 `<div data-schema-version="9">` 并保持纯净 `<span class="math">` / `<pre class="math">` 节点；若含原图裁片，通过 Zotero 10 原生 `Zotero.Attachments.importEmbeddedImage` 转为 `data-attachment-key` 附件并自动随笔记清理。

## 离线回归

在根目录执行 `make test`（需要 Node.js 18+）或 `make build`（追加 Python 3.9+ 打包与逐字节校验）：
- 语法检查：覆盖 `src/bootstrap.js`、`src/lib/*.js` 与 `tests/trial.js`。
- 单元测试：`verify.cjs`、`response-test.cjs`、`anchors-test.cjs`、`math-test.cjs`（16 项）、`prompts-parse-test.cjs`（21 项）、`render-test.cjs`、`tasks-test.cjs`（12 组）、`pdf-preview-test.cjs`（7 组，覆盖 PG-011 链接解析、锚点识别、图注匹配、LRU 缓存、方案 A 拦截、零误伤与干净卸载）、`workflow-test.cjs`（20 大场景，含多域降级、短引数字及百分号覆盖、逐面板证据校验、引用上下文、旧逐图回答兼容、逐图补缺、错图拒绝、取消与复用、非模态发送确认、缓存命中、离线重排、旧缓存诚实提示、分模块刷新失败回退、40 页分批续传、扫描件/换 PDF、无标注裁片与原生图片保存、延迟响应与后台关窗续跑、关闭缓存会话找回、原生 `cancellerReceiver` 取消与迟到响应隔离、360s 超时/HTTP 失败释放、异常退出重启中断恢复、零 `%`/ETA 断言、标准公式节点与正体/科学计数法美化、防 CommonMark 实体与路线截断、多论文串行队列与无缓存保护、后台通知与 `history.json` 脱敏/开关/清除），以及 Python 单测 `tests/update-manifest-test.py`（8 项，覆盖 `scripts/update_manifest.py` 清单生成、历史版本合并排序、标签/版本核对、HTTPS 约束、损坏清单拦截与篡改哈希校验）。
- 打包验证：`scripts/build.py` 校验 `manifest.json`（版本号、插件 ID、HTTPS `update_url` 与 Zotero 兼容范围）、解析 XHTML、按 18 文件白名单生成 `dist/PaperGuide-<version>-dev.xpi` 并逐项比对字节。不会安装或访问用户库。

## 隔离 Zotero 原生自动更新测试

在根目录执行 `python3 scripts/test_update.py`（需先执行 `make build` 生成 `dist/PaperGuide-0.3.25-dev.xpi`，零外部网络请求、不碰日常库）：
- Phase 1：启动本机 `127.0.0.1` 临时 HTTP 服务，在独立 Zotero 10 配置目录中用 `scripts/update_manifest.py` 生成真实 `updates.json`，依次实测发现并就地升级 `0.3.6` → `0.3.6.1` 且逐字节保留 `settings.json`/`history.json`/`index.json`、篡改 SHA-256 被 Zotero 拒绝（`ERROR_INCORRECT_HASH`）、不兼容 Zotero `11.0–11.*` 被跳过、混合清单正确选择兼容版本 `0.3.6.2` 升级。
- Phase 2：对同一隔离配置冷重启，确认升级后版本保持启用、菜单已注册且原有设置完好。
- Phase 3：在另一全新隔离配置中保持默认 `extensions.checkUpdateSecurity = true`，安装未修改的 `dist/PaperGuide-0.3.25-dev.xpi`，确认 HTTPS `update_url` 通过 Zotero 安全检查并正常激活。

## 隔离 Zotero 测试

准备与基准相同的本机 22 页 PDF，运行下列命令。第一条仅创建独立目录，第二条才启动测试实例。不要把其中的 XPI 安装进日常库。

```sh
python3 scripts/testprofile.py "/path/to/raissi-2019.pdf"
/Applications/Zotero.app/Contents/MacOS/zotero -no-remote -profile "/path/printed/by/first/command/profile"
```

第二条的 profile 参数替换成第一条输出的完整路径。脚本会复制 PDF 到 .local/trial-*/，在新配置中注入 tests/trial.js。测试检查数据目录，使用模拟传输，不要求真实 Key。脚本会在隔离库新增测试条目和笔记，不能用来验证真实服务。查看同级 status 文件，预期 anchors [5,7,3,[5,6],5,10,15,null]、calls 1、relayout 1 true，两种笔记均通过正文、公式、链接与原生图片附件检查，最后出现 done。请用 Journal of Computational Physics 378 (2019) 686–707 的 22 页期刊版。同为 22 页的 Part I 预印本页码不同。裁片使用固定测试坐标，仅验证保存流程。关闭实例后按需清理该测试目录。

## 发布前

先提交源码和测试，明确兼容范围。检查本地建卡、两种保存、缓存命中、取消、无 PDF、多附件、旧设置、错误恢复。新增真实 API 测试单独确认资料范围与预算。升级版本后构建、核对 ZIP 白名单并留存哈希。修复交付默认直接安装到日常 Zotero 并核验，除非用户限定只改源码、测试或打包。保持插件 ID 不变。后续优先将纯响应解析与渲染拆出可单测模块，同步更新打包白名单和测试配置脚本。

逐图回归见 tests/workflow-test.cjs 的 figureRegression。auditFigureSections 核验回答，arrangeFigure 在展示时读取本地表格，预览 DOM 单独折叠，保存使用完整 HTML。检查无图例、表号重复、不同主题、列表及百分号反例。旧缓存只读，不补造已丢弃的原文。

## 标签发布与恢复

1. 在 `main` 验收并推送版本提交，确认 [PaperGuide checks](https://github.com/ZhangZhuorui5850/PaperGuide/actions/workflows/checks.yml) 通过。普通分支推送只运行检查。
2. 在已验收的提交上创建与 manifest 版本对应的标签，只推送该标签。例如版本号为 `X.Y.Z` 时，执行 `git tag -a vX.Y.Z -m "PaperGuide vX.Y.Z"` 和 `git push origin vX.Y.Z`。不要移动已发布标签。
3. [发布工作流](../.github/workflows/release.yml) 拉取完整历史。[来源检查](../scripts/prepare_release.sh) 要求版本标签指向 `origin/main` 历史中的提交，且标签与该提交的 manifest 匹配。按标签构建、测试并核验 XPI。已有 Release 只读核验 XPI 和 SHA256SUMS.txt，内容不一致时停止。源码修复应使用新版本。
4. 在 GitHub 的 Settings → Environments → github-pages 中，保留 Selected branches and tags，分别设 Branch `main` 与 Tag `v*`。仓库环境按触发来源授权。标签匹配和提交祖先校验分别由环境与工作流执行。
5. 同时检查 Release 和 Pages 两个任务。若仅 Pages 失败，修复原因后优先重跑失败任务。制品过期时，在 [PaperGuide release](https://github.com/ZhangZhuorui5850/PaperGuide/actions/workflows/release.yml) 选择 Run workflow、分支 `main`，输入已有标签。留空会查找 main 清单版本对应的已有标签。核对公网 [updates.json](https://zhangzhuorui5850.github.io/PaperGuide/updates.json) 的版本、下载地址和 SHA-256，并验证旧版本条目仍在。
