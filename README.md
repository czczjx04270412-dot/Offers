# offers 本地项目

<img src="website/frontend/public/imgs/offers-logo.png" alt="offers" width="160" />


当前统一目录为 `D:/knownai`。

| 文件夹 | 当前内容 |
| --- | --- |
| `website/` | 官网首页、应用入口、公共主题与根状态组合 |
| `ai-job-application/` | 原有网申工程，按用户要求保留 |
| `ai-resume-optimization/` | 简历上传、模板、编辑、优化审核与导出源码 |
| `ai-mock-interview/` | DeepInterview 模拟面试源码，前端在 `apps/web/`，后端在 `apps/agent/` |
| `agent-learning/` | 从智图迁移的学习规划、知识图谱、学习助手及独立服务 |

官网和简历功能通过 npm Workspaces、Vite 别名连接，共用一套本地运行与依赖锁。根目录依赖锁为 `package-lock.json`。

模拟面试工程使用独立的 pnpm/uv 依赖管理，本地前端地址为 `http://127.0.0.1:3000/setup`，后端地址为 `http://127.0.0.1:8000`，本地 LiveKit 地址为 `ws://127.0.0.1:7880`。已接入百炼的 Qwen、Paraformer 和 CosyVoice。模型密钥与参数位于工程根目录 `.env`，后端优先读取此文件，网页端的 LiveKit 参数位于 `apps/web/.env.local`。公司检索与知识库目前使用示例适配器。

## 本地官网

```powershell
Set-Location 'D:/knownai'
npm run setup
npm run dev
```

打开 [本地官网](http://127.0.0.1:5186/)，也可以双击 `website/启动本地官网.cmd`。

双击启动脚本会检查并启动简历 API、邮箱、官网岗位库、模拟面试网页与 API、LiveKit 和语音 Worker。
岗位库复用已配置的本地 Docker 容器，模拟面试复用工程现有 `.env` 和依赖。
已运行的服务会直接复用。功能服务检查入口为 `website/start-local-features.ps1`，后台日志位于 `.local-preview/full-local/`。

详细来源、代码对应关系、原副本清理与验证见 [代码位置迁移文档](代码位置迁移.md)。

### 本地简历优化服务

简历后端位于 `ai-resume-optimization/service/`，使用独立的依赖锁。
首次启动会根据 `server/.env.resume-local.example` 创建 `server/.env.resume-local`，
在其中填写 `DEEPSEEK_API_KEY` 后即可优化。密钥仅保存在服务端本地文件。

`npm run setup` 同时安装官网与简历服务依赖。`npm run dev` 和官网启动脚本会检查并启动
5190 简历服务，官网通过同源 `/api/resume/*` 调用。已有健康服务会直接复用。
单独前台运行服务可用 `npm run resume:api`，回归验证可用 `npm run resume:test`。
后台服务日志位于 `.local-preview/resume-service/`。修改 API Key 后保存即可生效。

## 官网模拟面试

官网首页的 AI模拟面试入口进入 `/interview`，面试应用由同源 `/mock-interview/*` 提供。官网入口源码位于 `ai-mock-interview/consumer/src/`。

在另一个终端从统一根目录启动官网模式的面试页面服务。

```powershell
npm run interview:dev
```

模拟面试沿用自己的 pnpm/uv 依赖和根目录 `.env`。Python API、LiveKit 与语音 Worker 按独立工程的方式运行。生产编译使用 `npm run interview:build`，面试生产服务使用 `npm run interview:start`。

接口边界与回滚方式见 [模拟面试接入记录](website/docs/adr/003-mock-interview-integration.md)。
