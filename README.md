# KNOWVIA · 网申投递

本分支维护 `ai-job-application/`；完整官网和统一启动配置在 `main`。

| 目录 | 内容 |
| --- | --- |
| ai-job-application/consumer/src | 官网岗位检索、数据库结果与 BOSS 实时结果展示 |
| ai-job-application/consumer/extension | 当前 Chrome/Edge 的 BOSS 岗位读取助手 |
| ai-job-application/catalog | 官网岗位采集、目录 API、数据库契约及验证测试 |
| ai-job-application/boss_app、core、static、tests | 保留原型工程及其聊天、投递参考实现；不等于官网已接入这些功能 |

官网集成：使用 `main` 根目录的 `npm ci`、`npm run dev`。该分支的 `ai-job-application/` 可按同名目录集成到 main。
原型启动方式见模块 README。原型前端构建产物不入库，需要按原工程命令构建。
岗位库配置、Linux 数据库工具约束与测试方法见 `ai-job-application/catalog/README.md`。
不上传登录会话、岗位运行数据库、真实简历、API 密钥或工作台。
