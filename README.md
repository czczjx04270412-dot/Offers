# KNOWVIA 官网

官网分支：`codex/website`。这里是当前已确认的 KNOWVIA 官网代码，保留原有设计与交互。

## 已包含

- 白底关键词流动、可拖动旋转的文字地球首页。
- 首页下方的功能介绍、使用步骤、资源、常见问题、关于和页脚；介绍文案留白状态保持原样。
- 当前已接通的简历上传、模板、编辑器、岗位优化结果页面和 PDF 导出前端。
- 其他功能入口及登录保留现有占位状态。

框架为 React 19 + TypeScript + Vite，使用 Ant Design、LESS 和 React Router。源码位于 `frontend/src/`，首页位于 `frontend/src/pages/Home/`。

## 本地运行

要求 Node.js 24 或以上和 npm 11。在仓库根目录执行：

```sh
npm run setup
npm run dev
```

打开 <http://127.0.0.1:5186/>。`setup` 会通过 `frontend/package-lock.json` 安装前端依赖。

## 检查与构建

```sh
npm run build
npm run test:e2e
```

构建产物在 `frontend/dist/`。浏览器测试覆盖首页和现有简历流程，使用合成文档与拦截的 AI 响应，不调用付费模型。Windows 使用 Microsoft Edge；其他系统先在 `frontend/` 运行 `npx playwright install chromium`。测试端口为 5197。

## 与简历服务的关系

本分支保存现有官网前端，保持首页到简历功能的跳转。完整的简历本地 AI 服务、岗位知识源及独立简历应用放在 [`codex/ai-resume-optimization`](https://github.com/czczjx04270412-dot/KNOWVIA/tree/codex/ai-resume-optimization)。

官网前端默认将 `/api/resume/*` 代理到 `http://127.0.0.1:5190`。需要真实 AI 优化时，按简历分支的说明启动本地 API；仅查看官网无需启动 API。此处不包含密钥、真实上传简历或生产服务配置。当前上传为源码归档，尚未部署上线。

## 来源

简历编辑器基于 [respect-778/zhitu](https://github.com/respect-778/zhitu)，其 MIT 许可证保留在 `frontend/LICENSE`。
