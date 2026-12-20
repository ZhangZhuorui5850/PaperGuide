# PaperGuide · Zotero 论文阅读助手

选中一篇论文，在 Zotero 里生成能跳回原文、可以继续手写的双语子笔记。AI 负责帮助读者理解研究问题、方法和证据，读者自己完成判断与总结。

**当前源码版本为 0.2.0-dev（已完成阶段 1–4 全面升级与离线自动化验证；日常库基线仍为 0.1.1，需手动安装确认）**。已完成组合/跨页公式定位、安全数学上下标与 Zotero 10 原生数学节点、v2 直观教学与学术翻译提示词、自适应论文结构排版、显式离线重排、分模块刷新以及可选无标注原图裁片嵌入。下一步是在隔离库与真实 API 下做实景验收，详见 [路线图](ROADMAP.md) 与 [变更记录](CHANGELOG.md)。

## 从哪里开始

| 需要做什么 | 入口 |
|---|---|
| 安装、配置、迁移设置 | [使用指南](docs/USAGE.md) |
| 理解最初需求、走过的弯路与取舍 | [项目历程与产品原则](docs/JOURNEY.md) |
| 看真实论文的评估和具体改写示例 | [Raissi 2019 基准](docs/RAISSI.md) |
| 排期、逐项验收 | [阶段目标与待办](ROADMAP.md) |
| 找到提示词、界面、解析、缓存和笔记代码 | [开发与测试](docs/DEVELOPMENT.md) |
| 查版本、旧模板、安装包、审计和回滚 | [变更记录](CHANGELOG.md) · [迁移清单](docs/MIGRATION.md) |
| 查早期方案与竞品 | [调研](docs/history/PaperGuide-Research.md) · [设计初稿](docs/history/PaperGuide-Design.md) · [试验 Skill](docs/history/PaperGuide-Skill.md) |

## 本地开发

在仓库根目录执行，需 Node.js 18+、Python 3.9+、make，无第三方包依赖。

```sh
make test
make build
```

用 `make clean` 只清理开发包，保留正式版本和私人备份。构建生成 dist/PaperGuide-版本号-dev.xpi，不安装、不请求模型、不写日常库。源码以 src/ 为准。v0.1.0 和 v0.1.1 是迁移时补录的发布源码快照，开发工具与文档在 main 上。

**仅本机保留** archive/ 里的私人历史备份包和旧模板设置，以及 dist/ 安装包和 .local/ 测试数据。这些内容不随 Git 克隆。不要把整个目录打包公开。公开分发前需核对 PaperNote 衍生模板授权、署名及隐私信息。目前未启用插件自动更新。


## 持续开发

[GitHub 私有仓库](https://github.com/ZhangZhuorui5850/PaperGuide) · [持续集成](https://github.com/ZhangZhuorui5850/PaperGuide/actions) · [问题跟踪](https://github.com/ZhangZhuorui5850/PaperGuide/issues)

以 main 为基线，按路线图拆分小任务。建议在独立分支提交，通过拉取请求合并。推送 main 或向 main 提交拉取请求时，GitHub Actions 执行离线测试和 XPI 内容校验。流程不需要模型密钥，不会自动发布或安装插件。真实 Zotero 界面与模型质量仍需单独验证。

新版本同步更新 manifest、CHANGELOG 和测试记录。只在验证发布源码后打版本标签。提交问题时请勿附上私人论文、完整配置、密钥或未经脱敏的缓存。
