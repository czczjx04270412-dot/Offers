# KNOWVIA · 简历优化

本分支负责简历优化模块；完整官网在 `main`。本次更新保留原服务端、共享契约和知识库，接入当前模块化前端。

| 目录 | 内容 |
| --- | --- |
| ai-resume-optimization/src | 当前简历业务：上传、原件保存、八套模板、编辑、岗位匹配、AI 优化与结果审核 |
| frontend | 独立运行入口和官网公共样式；默认进入 /resume |
| server | 原有简历 API，保留历史实现 |
| packages、knowledge | 原有共享契约、认证与岗位知识库 |

使用 Node 24.12+，在根目录运行 `npm ci`。
运行 `npm run dev:web` 打开 http://127.0.0.1:5186/resume。
AI 服务：复制 `server/.env.resume-local.example` 为 `server/.env.resume-local`，填写自己的服务端配置，运行 `npm run dev:api`。
复制 `frontend/.env.example` 为 `frontend/.env.local`，使前端使用同源 API。

验证：`npm run build`、`npm run test:server`、`npm run test:e2e`。
浏览器测试使用合成简历和拦截的模型响应，不调用付费模型。
工作台不在本次上传范围内。完整官网使用同一份 `ai-resume-optimization/src/` 源码。
