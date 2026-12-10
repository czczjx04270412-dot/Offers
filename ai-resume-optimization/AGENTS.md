# KNOWVIA AI 简历优化

- 本目录拥有全部简历前端业务实现，源码在 `src/`。
- `api/` 负责优化、匹配、快照和保存适配。`lib/` 负责文件解析、原件存储、对比和导出。
- `components/` 包含编辑器和八套模板，`pages/` 包含上传、模板选择、优化和结果审核。
- `store/` 保存简历与优化领域状态，`layouts/` 保存简历顶部 Logo 和 AI 操作栏。
- 通过 `src/routes.tsx` 提供路由，由统一应用组合。依赖通过上级 npm Workspaces 安装，验证命令在 `D:/knownai` 执行。
- 保留源文定位、快照校验、取消、确认应用、重试和撤回行为。浏览器测试使用官网工程中的合成夹具。
- 官网网申使用工作台上传的投递简历模板。工作台复用本模块的文件解析能力，投递模板由工作台按账号单独保存。
- `service/` 保存本地 Fastify API、共享契约及岗位知识库，服务端密钥位于 `service/server/.env.resume-local`。服务依赖独立安装，根目录提供 `resume:setup`、`resume:api`、`resume:test` 命令；`npm run dev` 自动检查启动。服务目录由 Vite 文件边界阻止浏览器下载。验证使用合成简历及模拟模型，避免提交真实用户材料。
