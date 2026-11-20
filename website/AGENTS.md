# KNOWVIA 本地开发

- 继承上级 `D:/knownai/AGENTS.md`。前端位于 `frontend/`，React 19、TypeScript、Vite、Ant Design 和 Less。
- 官网代码属于 `frontend/src/modules/website/`。
- 简历上传、模板、编辑器、岗位匹配与 AI 优化属于同级独立项目 `../ai-resume-optimization/src/`，通过 `@resume/*` 导入。
- 独立项目目录位于外层 `D:/knownai`。`ai-job-application/` 的 `consumer/` 提供官网岗位读取功能。`ai-mock-interview/consumer/src/` 提供模拟面试官网入口，通过 `@interview/*` 接入，面试业务归属其 `apps/web/` 和 `apps/agent/`。
- 已实现的官网与简历模块通过各自的 `routes.tsx` 提供页面路由，统一由 `frontend/src/app/routes.tsx` 组合。未开放功能的历史 URL 在应用层承接通用提示页。
- 通用组件、主题和 Redux 根存储位于 `frontend/src/shared/`。模块间通过明确入口协作，简历业务实现归属简历模块。
- 安装、开发、构建和测试从统一根目录 `D:/knownai` 执行，依赖锁为上级 `package-lock.json`。本目录同名命令会转交给上级。
- 本地前端端口为 5186，浏览器测试为 5197。端口冲突先核对进程归属。
- 模拟面试入口为 `/interview`，同源 `/mock-interview/*` 固定代理到本地 3001。根目录 `npm run interview:dev` 启动官网模式的 Next.js 页面服务。Python API、LiveKit 和 Worker 沿用独立工程配置，密钥由服务端读取。
- 简历 API 沿用同源 `/api/resume/*`，代理目标默认为 `http://127.0.0.1:5190`，真实简历 AI 接入留待后续。网申通过 `consumer/extension/` 在用户当前 Chrome/Edge 读取岗位，BOSS与实习僧使用扩展后台请求，猎聘在同站点会话中请求并复用非激活连接页，返回 HTML 由官网隔离环境静态解析；不再代理 `/api/jobs` 或启动 8011。E2E 使用合成扩展消息和临时浏览器中实际加载的扩展，三个平台的后台请求、筛选、翻页、详情和缓存使用合成岗位验证。
- 保留现有页面、八套简历模板、原件字节、IndexedDB 和历史 localStorage 标识的兼容性。当前编辑稿和优化结果使用页面内存。
- 浏览器测试只使用 `frontend/tests/fixtures/` 的合成文件和拦截的模型响应。
- 环境密钥、真实简历、生成产物和本地日志进入忽略目录。原始 MIT 许可证位于根目录和 `frontend/LICENSE`。
- 代码位置映射、来源和回滚见 `docs/代码位置迁移.md`，逐文件记录见 `docs/migration/file-map.json`。
- `docs/source-history/` 保存迁移前文档，其旧路径和状态用于历史溯源。当前规则以本文件和新的迁移文档为准。
