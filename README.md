# KNOWVIA 模拟面试

本分支保存 `ai-mock-interview/` 及官网接入回归。

| 目录 | 内容 |
| --- | --- |
| `ai-mock-interview/apps/web` | 模拟面试网页、准备、面试记录和报告 |
| `ai-mock-interview/apps/agent` | Python 面试、语音、模型和评分服务 |
| `ai-mock-interview/consumer` | 官网 `/interview` 与同源 `/mock-interview` 接入 |
| `ai-mock-interview/packages` | 共享契约和组件 |
| `website/frontend/tests/mock-interview.spec.ts` | 官网入口合成回归 |

在模块目录使用 `pnpm install --frozen-lockfile` 安装依赖，配置参考 `.env.example`。
Python 和语音依赖按模块 README 使用 uv 安装。官网集成沿用 `main` 的公共应用入口，
在完整官网根目录运行 `npm run interview:dev` 与 `npm run dev`。
网页测试在模块目录运行 `pnpm --filter @deepinterview/web test`。
