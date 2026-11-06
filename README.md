# KNOWVIA · AI 简历优化

分支：`codex/ai-resume-optimization`。

包含已开发的简历导入、八套模板、内容与样式编辑、岗位匹配分析、AI 优化前后对比、确认/撤回及 PDF 导出。本分支从官网中拆出独立入口，访问 `/` 会进入 `/resume`。

## 目录

- `frontend/`：React + TypeScript + Vite 简历编辑器。
- `server/`：Fastify 本地优化和岗位匹配接口、DeepSeek 调用、逐段计划与质量检查。
- `packages/`：被本地服务引用的共享协议与令牌工具；保留原包名兼容导入。
- `knowledge/roles/`：运营、开发、产品岗位规则。
- `knowledge/star/`：STAR 方法与事实保护规则。

服务端保留当前调用链所需的共享场景代码，但入口只启动简历本地接口。未打包官网首页、其他功能应用、完整平台后端、数据库或正式鉴权服务。

## 本地运行

要求 Node.js 24 或以上，npm 11。

```sh
npm ci
```

复制 `server/.env.resume-local.example` 为 `server/.env.resume-local`，只填写 `DEEPSEEK_API_KEY`。其余配置可保持示例值；密钥文件已被 Git 忽略。

在仓库根目录打开两个终端：

```sh
# 终端一：本地 API（5190）
npm run dev:api

# 终端二：前端（5186）
npm run dev:web
```

打开 <http://127.0.0.1:5186/resume>。请使用以上根目录命令，保证知识源相对路径从 `server/` 正确解析。

## 检查

```sh
npm run build
npm run test:server
npm run test:e2e
```

浏览器测试使用合成简历和拦截的 AI 响应，不会调用付费模型。Windows 默认使用 Microsoft Edge；其他系统需先运行 `npx playwright install chromium`。测试服务使用 5197 端口。

## 数据与部署边界

原始上传件在当前浏览器保存；编辑稿、优化稿和分析结果用于当前会话与导出，不写入业务数据库。本地 API 具有短时进程内缓存，不保存简历到文件。

本分支是本地开发版本，未接入正式 Web 登录、计费、任务授权和生产数据库；本地 API 只监听回环地址，不能作为已鉴权的公网业务服务部署。

官网分支为 `codex/website`。`codex/ai-mock-interview`、`codex/ai-job-application`、`codex/agent-learning` 是占位分支，未上传业务代码。

## 来源与许可证

简历前端基于 [respect-778/zhitu](https://github.com/respect-778/zhitu)，原 MIT 许可证保留在 `frontend/LICENSE`。运行参数、包布局、独立入口和知识源路径为本次拆分适配；原本地开发目录未修改。
