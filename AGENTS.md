# KNOWVIA 项目目录

- 用户指定的根目录为 `D:/knownai`，使用 npm Workspaces。官网项目在 `website/`，根目录命令为 `npm run setup`、`npm run dev`、`npm run build`、`npm run test:e2e`。
- `ai-job-application/` 保留原有网申项目，原工程已有文件保持原样。用户授权的 `consumer/` 通过 `@jobs/*` 接入官网：`consumer/extension/` 在用户当前 Chrome/Edge 中登录并只读搜索 BOSS，`consumer/src/` 持有当前网页内存结果。官网不再启动独立 Firefox 或 8011，不调用 AI、聊天或投递模块。
- 简历全部业务源码位于独立目录 `ai-resume-optimization/src/`，通过 `@resume/*` 别名供官网的应用入口使用。
- `ai-mock-interview/` 为 DeepInterview 模拟面试独立工程，2026-11-09 从 `D:/小橙子工作台/DeepInterview` 迁入。前端位于 `apps/web/`，后端位于 `apps/agent/`，沿用工程内的 pnpm/uv 依赖管理。本地前端为 3000，后端为 8000，LiveKit 为 7880。百炼模型和语音服务参数位于工程根目录 `.env`，后端优先读取此文件，网页端 LiveKit 参数位于 `apps/web/.env.local`。Python 语音依赖使用 `uv sync --extra dashscope` 安装。公司检索与知识库仍使用示例适配器。
- 官网首页在 `website/frontend/src/modules/website/`，应用组合和公共样式在 `website/frontend/src/app/`、`shared/`。
- 根存储在应用组合点注册简历 reducers。保留现有 URL、八套模板、原件字节、IndexedDB 与历史存储键的兼容性。
- 本地前端为 5186，测试为 5197。测试使用合成简历和被拦截的 AI 响应。服务器、数据库和真实模型服务按后续阶段处理。
- 迁移与旧副本清理的记录入口为根目录 `代码位置迁移.md`。
- 模拟面试官网入口为 `/interview`，通过 `@interview/*` 导入 `ai-mock-interview/consumer/src/`。同源 `/mock-interview/*` 固定代理到本地 3001，使用 `npm run interview:dev` 启动官网模式的 Next.js 页面。客户端路径使用 `appPath`，密钥由原模拟面试服务端读取。
