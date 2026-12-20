# 本机迁移与回滚

目标目录 ~/Code/mine/PaperGuide。原工作区 ~/Documents/Codex/2026-12-19/zotero-gemini。根路径 /Code 不存在，使用已有的个人开发目录。原工作区没有 Git 历史，v0.1.0、v0.1.1 为迁移时据本地已发布源码补录的标签。

## 本机索引

| 路径 | 用途 |
|---|---|
| src/ | 唯一活动源码，来自 work/pg 的 0.1.1 |
| scripts/、tests/ | 调整为不依赖旧工作区的脚本与回归用例 |
| docs/history/ | 初版设计、开源调研、Skill 及 0.1.0 使用说明的原样副本 |
| dist/ | 两个原版 XPI 的副本和可再生成的开发包 |
| archive/outputs/AI阅读设置.txt | 旧 Better Notes 仍在使用的设置，旧工作区 outputs 链接指向这里 |
| archive/legacy-2026-12-19.zip | 私人备份，含历次模板、设置快照、旧工具源码、隔离测试记录与 Gemini 审计。按需解压到单独目录，勿运行历史部署脚本 |

## 清理记录

最初迁移的 2,928 个文件已逐项验证。整理后删除第三方克隆、安装器、临时依赖、PDF 文本与渲染图、构建副本、旧清单和失效的 work 入口。两个发布包仅在 dist/ 各留一份。独有历史资料合并后逐项核对压缩包内容，快照不随设置修改而更新。archive/ 和 dist/ 均未提交，换机需单独私密备份。不要运行 git clean -fdx。

旧模板依赖原工作区 outputs 兼容链接和 Zotero 配置目录的 papernote-vision/paper-render。移动本项目时检查链接指向，保留设置文件。日常库、已安装插件、登录管理器、附件和运行时缓存均未移动。PaperGuide 本身不依赖 archive/。

## 调研源码版本

清理时各仓库无本地修改或暂存，提交与上游跟踪分支一致。需要复查时在项目外克隆并检出对应提交。早期调研中的 work/patched、work/compact.swift 等路径对应私人备份内的文件。

| 上游 | 调研时的提交 |
|---|---|
| [llm-for-zotero](https://github.com/yilewang/llm-for-zotero) | `1419ce62c9817300a48f20faffadf71718236d11` |
| [papersgpt-for-zotero](https://github.com/papersgpt/papersgpt-for-zotero) | `a2da5b7b4606afe585fde1e0ee864824c0eba136` |
| [zotero-better-notes](https://github.com/windingwind/zotero-better-notes) | `6dbffa145e894d14ad10e50d28619207ae1a1285` |
| [zotero-gpt](https://github.com/MuiseDestiny/zotero-gpt) | `b6dd5c18af28b84a34e04b1f6b973cd840669a43` |
| [zotero-mcp](https://github.com/cookjohn/zotero-mcp) | `d123dce72cb3229b5b9b4ba145f48f2711af3319` |

## 发布文件 SHA-256

- PaperGuide-0.1.0.xpi　d4b8269abc3eb8d4cbe5098240c400c74d20b75f6eafeb78d2a4dc3aef2d314e
- PaperGuide-0.1.1.xpi　fad6244bd1d9ed231d49c3de8b8b9efaa3ae6406a11b6e15a82dd6c495828448

迁移时日常库插件哈希与 0.1.1 一致。两版各三个包内文件分别与源码逐字节一致。开发包使用固定 ZIP 时间戳，容器哈希可能与原包不同，比较时核对内部三个文件。

## 回滚

- 代码比较使用 git diff v0.1.0 v0.1.1 -- src。要复现实验，先在单独分支或工作树检出对应源码，保留 main 上的工具。不要覆盖未提交修改。
- 插件回退前退出 Zotero 并私密备份配置。在隔离库验证兼容性后，通过插件管理器从文件安装留存 XPI。0.1.0 有已知响应问题，优先保留 0.1.1。回退插件不会撤销已保存的笔记。
