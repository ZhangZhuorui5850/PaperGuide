# 本机迁移与回滚

目标目录 ~/Code/mine/PaperGuide。原工作区 ~/Documents/Codex/2026-12-19/zotero-gemini。根路径 /Code 不存在，使用已有的个人开发目录。原工作区没有 Git 历史，v0.1.0、v0.1.1 为迁移时据本地已发布源码补录的标签。

## 本机索引

| 路径 | 用途 |
|---|---|
| src/ | 唯一活动源码，来自 work/pg 的 0.1.1 |
| scripts/、tests/ | 调整为不依赖旧工作区的脚本与回归用例 |
| docs/history/ | 初版设计、开源调研、Skill 及 0.1.0 使用说明的原样副本 |
| dist/ | 两个原版 XPI 的副本和可再生成的开发包 |
| archive/outputs/ | 原始交付物，含 Better Notes 历轮 YAML、原模板备份、旧模板 AI阅读设置.txt、预览、历史安装包 |
| archive/work/ | 原工作区快照，含 pg-v010、pg、pg-backup、pg-test-011.txt、旧 JS/Python/Swift 脚本和临时数据 |
| archive/work/research/ | 五个第三方源码仓库，保留各自 Git 与授权，不纳入本仓库 |
| archive/work/eval/ | 本机论文逐页文本和部分渲染图，仅供私人复核 |
| archive/zotero_audit_report.md | 从 Gemini 自有工作区复制的历史审计，原件未移动 |
| archive/inventory.json | 移动前 work 与 outputs 共 2,928 个文件的 SHA-256，迁移后逐项比较通过 |

原 work、outputs 在同一文件系统内移动，旧位置各保留一个软链接。旧 Better Notes 设置仍指向原 outputs/AI阅读设置.txt。链接指向同一份内容，不是第二份备份。旧设置被用户修改后清单差异属于正常变化。请勿随意删除 archive 或变更项目目录名。旧脚本可能写入真实配置，默认只读参考。

Zotero 日常库、附件、原模板、已安装插件、登录管理器、插件设置及其运行时缓存仍在原处。没有迁移其他应用自己的工作目录。Git 不包含 archive、dist 和 .local，换机需要单独私密备份这些本机材料。不要执行会删除忽略文件的 git clean -fdx。

## 发布文件 SHA-256

- PaperGuide-0.1.0.xpi　d4b8269abc3eb8d4cbe5098240c400c74d20b75f6eafeb78d2a4dc3aef2d314e
- PaperGuide-0.1.1.xpi　fad6244bd1d9ed231d49c3de8b8b9efaa3ae6406a11b6e15a82dd6c495828448

迁移时日常库插件哈希与 0.1.1 一致。两版各三个包内文件分别与源码逐字节一致。开发包使用固定 ZIP 时间戳，容器哈希可能与原包不同，比较时核对内部三个文件。

## 回滚

- 代码比较使用 git diff v0.1.0 v0.1.1 -- src。要复现实验，先在单独分支或工作树检出对应源码，保留 main 上的工具。不要覆盖未提交修改。
- 插件回退前退出 Zotero 并私密备份配置。在隔离库验证兼容性后，通过插件管理器从文件安装留存 XPI。0.1.0 有已知响应问题，优先保留 0.1.1。回退插件不会撤销已保存的笔记。
- 撤销目录迁移时，先备份项目并关闭相关应用，确认旧 work、outputs 仍是指向本项目归档的软链接。仅移除这两个链接，再将对应实体目录移回原处，核对旧 AI阅读设置.txt 可读取。不要递归删除链接下的内容。独立仓库可继续保留。
