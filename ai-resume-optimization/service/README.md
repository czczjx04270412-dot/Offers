# 简历服务端

保留自原 `codex/ai-resume-optimization` 分支的 Fastify 服务、共享契约与岗位知识库。
业务源码与原分支逐字节一致；为完整官网提供独立的本地 API 启动入口。

在此目录运行 `npm ci`，把 `server/.env.resume-local.example` 复制成
`server/.env.resume-local` 并自行配置服务端密钥，再运行 `npm run dev:api`。
默认监听 5190，官网通过 `/api/resume/*` 代理连接。密钥不提交到 Git。
验证：`npm run build`、`npm run test:server`。前端代码在上级 `src/`。
