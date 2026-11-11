# KNOWVIA · 模拟面试

本分支维护 `ai-mock-interview/`；完整官网在 `main`，工作台不在本次上传范围内。

| 目录 | 内容 |
| --- | --- |
| ai-mock-interview/apps/web | 模拟面试网页、记录、报告和设置 |
| ai-mock-interview/apps/agent | Python 面试、语音和模型服务 |
| ai-mock-interview/consumer | 官网 /interview 入口及 /mock-interview 同源接入 |
| ai-mock-interview/packages、cli | 共享代码和原型工具 |

在模块目录使用 pnpm 11.5.2 安装：`pnpm install --frozen-lockfile`。
独立工程配置和启动见 `ai-mock-interview/README.md`，语音依赖按模块说明使用 uv 安装。
官网模式在 main 根目录运行 `npm run interview:dev`（3001），同时运行 `npm run dev`（5186）。
服务端配置从 `.env.example` 自行填写；真实 `.env`、录音、会话记录与模型密钥不上传。
网页测试：在模块目录运行 `pnpm --filter @deepinterview/web test`。
