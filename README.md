# KNOWVIA

`main` 保存完整官网及已接入的简历、网申、模拟面试模块。功能分支按下表维护，官网直接在 main 维护。

| 分支 | 业务代码 | 说明 |
| --- | --- | --- |
| main | website/ 以及下列模块 | 完整官网；不再使用 codex/website |
| codex/ai-resume-optimization | ai-resume-optimization/src/ | 简历优化；该分支另保留独立前端与原 server/packages/knowledge |
| codex/ai-job-application | ai-job-application/ | 岗位检索、浏览器助手、官网岗位库和原型 |
| codex/ai-mock-interview | ai-mock-interview/ | 模拟面试网页、Python 服务及官网接入 |

## 运行完整官网

使用 Node 24.12+（24.x），在仓库根目录执行：

```sh
npm ci
npm run dev
```

打开 http://127.0.0.1:5186/ 。构建：`npm run build`；浏览器回归：`npm run test:e2e`（Windows 使用 Edge，其他平台需安装 Playwright Chromium）。

## 按需启动业务服务

- 简历：当前全部业务源码在 `ai-resume-optimization/src/`。原简历分支 API、共享契约和知识库保存在 `ai-resume-optimization/service/`，按该目录 README 执行 `npm ci` 与 `npm run dev:api`，监听 5190。将 `website/frontend/.env.example` 复制为 `.env.local` 后重启官网，使用同源简历 API。
- BOSS：开发版助手在 `ai-job-application/consumer/extension/`，需要用户当前 Chrome/Edge 安装并登录 BOSS；官网实时搜索结果不整体入库。当前网页读取不调用 AI。
- 企业官网岗位库：见 `ai-job-application/catalog/README.md`；运行 API 使用 `npm run catalog:api`（5198），生产采集/数据库需要独立配置，不包含本地已有岗位数据。数据库操作需模块文档指定的 Linux 环境。
- 模拟面试：进入 `ai-mock-interview/` 执行 `pnpm install --frozen-lockfile`，按其 README 配置 Python API、LiveKit 与模型服务；回到根目录运行 `npm run interview:dev`（3001）。官网 `/interview` 经同源 `/mock-interview` 接入。

浏览器页面可以独立启动，真实 AI、语音和岗位库服务需要各自配置；缺少服务配置不代表代码缺失。API 密钥只放服务端环境文件。

## 同步规则

各功能分支保持对应业务目录名称。网申和面试模块从功能分支同步同名目录；简历业务同步 `ai-resume-optimization/src/`，其独立分支的 `server/`、`packages/`、`knowledge/` 对应 main 的 `ai-resume-optimization/service/` 内同名目录。
本次未上传 `workspace/`、工作台交接文档、真实简历、浏览器登录会话、运行数据库、日志、依赖目录和构建产物。`codex/workspace`、`codex/agent-learning` 保持原状。
各模块原许可证保留在其目录。此仓库是代码交付，并非已完成线上部署或扩展商店发布。
