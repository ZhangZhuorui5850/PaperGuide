# 开发与验证

当前是原生 JavaScript + XHTML 的 Zotero 10 插件，发布内容仅三个文件。没有单独服务器，无需运行旧 Swift 工具或安装其他 AI 插件。早期设计稿包含未采用的技术选型。

## 代码导航

| 文件或符号 | 职责 |
|---|---|
| src/manifest.json | ID、版本与 Zotero 兼容范围。更新地址为占位符 |
| src/window.xhtml | 预览窗口、设置表单和按钮样式。正式笔记在 render 里生成 |
| src/bootstrap.js 的 startup、shutdown、launch、setup | 注册菜单、条目和附件选择、窗口生命周期、设置与预览 |
| defaults、config、safe、shape | 用户可改默认提示词、配置校验、约束和 JSON 协议。已保存设置优先于 defaults |
| documentOf、pageData、targetFile、analyze | 本地 PDF 读取、页面渲染、文件指纹、分批、确认及恢复 |
| credentials、editKey、policy、request | 本机登录管理器、保密规则、提供商 HTTP 调用 |
| unpack、normalize、clean、missing、verify | 响应字段转换、部分结果提示、原文锚点检验 |
| hands、render、guard、save | 两种手写区、笔记排版、父条目复查、创建子笔记 |

## 数据流与约束

1. 选择父条目和附件，先生成本地预览。设置文件位于配置目录 PaperGuide/settings.json，JSON 的 raw 字段是分区文本。模型密钥由本机登录管理器保存。
2. 用库、条目、附件指纹、题摘、笔记类型、模型、服务、实际提示词、温度、思考设置和协议等计算摘要。优先读取有效结果。修改默认提示词不会自动覆盖旧用户设置。
3. 全文模式读取 PDF 文字和页面图像，检查文件版本与复制权限。0.1.1 在 36 页、估算 32,000,000 字节、180,000 字符任一分批阈值处切分。是插件本地阈值，不代表服务商限制。超大单页停止。
4. 确认后单批直接生成，多批先逐页提取证据，再汇总证据文本。仅摘要模式不应生成全文定位。禁止将个人笔记和独立批注加入模型输入。
5. 结构约定含 title、abstract、focus、features、terms、route、visuals、papers、questions、limits。新字段同时考虑形状示例、兼容解析、缺项提示、缓存版本、渲染、两种笔记及测试。模型文本不作为可信 HTML。
6. verify 在本地以短引唯一命中重建页码。单个公式编号按行尾查找。组合编号是已知缺口。缓存中已归一化的定位可能不保留短引，旧记录不一定能重新定位。
7. 结果为摘要命名的 .json，批次证据为 .part，解析失败恢复为 .pending，临时图像在 job- 目录，结束时尝试清理。均留在用户配置目录，避免提交或复制到问题报告。

## 离线回归

在根目录执行 make test。tests/verify.cjs 模拟三个服务的 HTTP、分批覆盖、敏感标签、配置和锚点。tests/response-test.cjs 检查嵌套、中文别名、部分结果、空结果和伪造 verified。make build 先执行测试，再解析 XHTML 并按白名单打包，逐项比较 ZIP 内容。不会安装或访问用户库。

## 隔离 Zotero 测试

准备与基准相同的本机 22 页 PDF，运行下列命令。第一条仅创建独立目录，第二条才启动测试实例。不要把其中的 XPI 安装进日常库。

```sh
python3 scripts/testprofile.py "/path/to/raissi-2019.pdf"
/Applications/Zotero.app/Contents/MacOS/zotero -no-remote -profile "/path/printed/by/first/command/profile"
```

第二条的 profile 参数替换成第一条输出的完整路径。脚本会复制 PDF 到 .local/trial-*/，在新配置中注入 tests/trial.js。测试检查数据目录，使用模拟传输，不要求真实 Key。脚本会在隔离库新增测试条目和笔记，不能用来验证真实服务。查看同级 status 文件，预期 calls 1、anchors [5,7,5,6,5,10,15,null]、两次写入三项布尔检查均为 true、最后 done。脚本固定使用 22 页基准，换样本需调整断言。关闭实例后按需清理该测试目录。

## 发布前

先提交源码和测试，明确兼容范围。检查本地建卡、两种保存、缓存命中、取消、无 PDF、多附件、旧设置、错误恢复。新增真实 API 测试单独确认资料范围与预算。升级版本后构建、核对 ZIP 白名单并留存哈希。只有确认安装时才更新日常库，避免改变插件 ID。后续优先将纯响应解析与渲染拆出可单测模块，同步更新打包白名单和测试配置脚本。
