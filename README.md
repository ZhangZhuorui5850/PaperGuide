# <img src="src/icons/icon-96.png" width="48" height="48" alt="" /> PaperGuide · Zotero 论文阅读助手

选中一篇论文，在 Zotero 里生成能跳回原文、可以继续手写的双语子笔记。AI 负责帮助读者理解研究问题、方法和证据，读者自己完成判断与总结。

**当前已发布版本 [0.3.25](https://github.com/ZhangZhuorui5850/PaperGuide/releases/tag/v0.3.25)**（支持 Zotero 原生自动更新）· 新增[可拖动、钉住的 PDF 页码浮泡](docs/PG-011-pdf-page-preview-popup.md)，改进笔记排版和逐图引文核验。包含 v6 精选/完整导读、AI 逐图深入解读与自动高清裁图、图注与引用召回修复、证据核验与思考模式截断保护，同时保留[多份正文 PDF 选择](docs/PG-006-pdf-picker.md)与[折纸 P 图标](docs/PG-007-icon.md)。

**0.3.2 历史验收（已完成阶段 1–4、[PG-001 任务中心与队列/通知/历史](docs/PG-001-task-center.md)、[PG-002 标准数学公式渲染](docs/PG-002-math-rendering.md)、[PG-004 导读深度、公式排版美化与导出优化](docs/PG-004-note-quality-and-math-polish.md) 与 [PG-005 非模态发送确认与防冻结修复](docs/PG-005-nonmodal-confirm-freeze.md)，通过全部 8 套离线回归、19 场景工作流测试与 Zotero 10 隔离库及干净安装验证，并已安装启用至本机日常 Zotero 10）**。支持组合/跨页公式定位、预览与笔记一致的离线 KaTeX 标准数学公式渲染与多字母正体/科学计数法美化、v3 核心公式块级精讲与去复读提示词、自适应论文结构排版、显式离线重排、分模块刷新、可选无标注原图裁片、非模态发送确认、关窗后台续跑、可中止请求、异常退出恢复、多论文串行队列、原生后台通知与脱敏本地历史。详见 [路线图](ROADMAP.md)、[隐私说明](PRIVACY.md) 与 [变更记录](CHANGELOG.md)。

## 安装方式（Zotero 10）

1. **直接下载安装包（推荐）**：前往 [GitHub Releases](https://github.com/ZhangZhuorui5850/PaperGuide/releases) 下载最新版本的 `.xpi` 文件 → 打开 Zotero 10 → **工具 → 插件 → 右上角齿轮 → 从文件安装插件**（Install Plugin From File…），选中下载的 `.xpi` 即可安装。
2. **从源码自行构建**：克隆本仓库后在根目录执行 `make build`（需 Node.js 18+、Python 3.9+、make，无第三方依赖），将在本机生成 `dist/PaperGuide-<版本>-dev.xpi`（`dist/` 与 `*.xpi` 不随 Git 源码提交）。

## 从哪里开始

| 需要做什么 | 入口 |
|---|---|
| 安装、配置、任务队列、历史与公式使用 | [使用指南](docs/USAGE.md) |
| 了解数据边界、不上传项与隐私保护 | [隐私说明](PRIVACY.md) |
| 理解最初需求、走过的弯路与取舍 | [项目历程与产品原则](docs/JOURNEY.md) |
| 查需求与验收记录（任务中心 / 公式 / 分发 / 质量与稳定性） | [PG-001](docs/PG-001-task-center.md) · [PG-002](docs/PG-002-math-rendering.md) · [PG-003](docs/PG-003-provider-and-distribution.md) · [PG-004](docs/PG-004-note-quality-and-math-polish.md) · [PG-005](docs/PG-005-nonmodal-confirm-freeze.md) |
| 看真实论文的评估和具体改写示例 | [Raissi 2019 基准](docs/RAISSI.md) |
| 排期、逐项验收 | [阶段目标与待办](ROADMAP.md) |
| 找到提示词、界面、解析、缓存、任务和笔记代码 | [开发与测试](docs/DEVELOPMENT.md) |
| 查版本、旧模板、安装包、审计和回滚 | [变更记录](CHANGELOG.md) · [迁移清单](docs/MIGRATION.md) |
| 查早期方案与竞品 | [调研](docs/history/PaperGuide-Research.md) · [设计初稿](docs/history/PaperGuide-Design.md) · [试验 Skill](docs/history/PaperGuide-Skill.md) |

## 本地开发

在仓库根目录执行，需 Node.js 18+、Python 3.9+、make，无第三方包依赖。

```sh
make test
make build
```

用 `make clean` 只清理开发包，保留正式版本和私人备份。构建生成 dist/PaperGuide-版本号-dev.xpi，不安装、不请求模型、不写日常库。源码以 src/ 为准。v0.1.0 和 v0.1.1 是迁移时补录的发布源码快照，开发工具与文档在 main 上。

**仅本机保留** archive/ 里的私人历史备份包和旧模板设置，以及 dist/ 安装包和 .local/ 测试数据。这些内容已通过 `.gitignore` 排除，不随 Git 仓库分发。`0.3.6` 起接入 Zotero 10 原生自动更新（清单托管于 GitHub Pages，示例见 [updates.json.example](docs/updates.json.example)，边界见 [隐私说明](PRIVACY.md)）。

## 开源许可与致谢

本项目采用 [MIT License](LICENSE) 开源发布。PaperGuide 是独立编写的 Zotero 10 原生插件，零第三方运行依赖；笔记区块的视觉分区灵感源自社区 Better Notes / PaperNote 衍生风格，特此致谢。

## 持续开发

[GitHub 仓库](https://github.com/ZhangZhuorui5850/PaperGuide) · [发布下载（Releases）](https://github.com/ZhangZhuorui5850/PaperGuide/releases) · [持续集成](https://github.com/ZhangZhuorui5850/PaperGuide/actions) · [问题跟踪](https://github.com/ZhangZhuorui5850/PaperGuide/issues)

以 main 为基线，按路线图拆分小任务。建议在独立分支提交，通过拉取请求合并。推送 main 或向 main 提交拉取请求时，GitHub Actions 执行离线测试、XPI 内容校验与 `updates.json` 演练验证；推送 `v*` 版本标签（或在 Actions 从 main 手动选择已有版本标签）时，[发布流程](docs/DEVELOPMENT.md#标签发布与恢复)会检查该提交已合入 main，核对标签与包版本、测试、打包 `.xpi` 与 `SHA256SUMS.txt` 发布至 GitHub Releases，回下载校验 SHA-256 后自动生成并部署 `updates.json` 至 GitHub Pages。流程不需要模型密钥，不会自动安装插件。真实 Zotero 界面与模型质量仍需单独验证。

新版本同步更新 manifest、CHANGELOG 和测试记录。只在验证发布源码后打版本标签。提交问题时请勿附上私人论文、完整配置、密钥或未经脱敏的缓存。
