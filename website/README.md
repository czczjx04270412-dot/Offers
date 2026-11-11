# KNOWVIA

本地前端工程，包含官网与求职功能模块。

| 模块 | 代码目录 | 页面 |
| --- | --- | --- |
| 官网 | `frontend/src/modules/website/` | `/` |
| AI 简历优化 | `../ai-resume-optimization/src/` | `/resume`、`/resume/:id/templates`、`/resume/:id`、`/resume/:id/optimize` |


原有 `/applications`、`/interview`、`/interview-assistant` 由应用层承接通用准备中页面。外层项目目录见 `D:/knownai/README.md`，原有网申工程按用户要求保留，其他独立项目目录先留空。首页展示白色文字流、可拖动旋转的文字地球及已设计的后续内容。简历模块包含文件导入、八套模板、内容编辑、优化审核和 PDF 导出。

## 本地运行

使用 Node.js 24 或以上和 npm。在 `D:/knownai` 执行。

```powershell
npm run setup
npm run dev
```

浏览器地址为 [http://127.0.0.1:5186/](http://127.0.0.1:5186/)。也可以双击根目录的 `启动本地官网.cmd`。

依赖通过上级 `package-lock.json` 和 npm Workspaces 安装在新工程内。`frontend/.env.development` 提供本地公开接口路径，个人覆盖配置可写入被忽略的 `.env.local`。

## 数据与 AI

原始 PDF、Word 文件按原始字节存储在同一浏览器、同一访问源的 IndexedDB 中。编辑稿与优化结果保存在页面内存，完成编辑后及时导出。沿用 `http://127.0.0.1:5186` 和原有存储标识时，可继续读取该访问源已有的原件。

当前阶段可运行官网、上传、选模板、编辑和 PDF 导出。真实 AI 生成依赖后续启动的本地 API，同源 `/api/resume/*` 已配置为代理到 `http://127.0.0.1:5190`。服务端源码当前位于 `D:/Xiaochengzi/server/api`，其模型密钥由服务端环境管理。

## 验证

```powershell
npm run build
npm run test:e2e
```

构建输出到 `frontend/dist/`。浏览器回归使用 5197 端口、合成简历和拦截的 AI 响应，Windows 使用 Microsoft Edge。其他系统可在 `frontend/` 安装 Playwright Chromium 后运行。

## 代码来源与迁移

源工作区为 `D:/Xiaochengzi/website/resume/zhitu`，Git 历史在新根目录独立保留。编辑器基于 `respect-778/zhitu`，MIT 许可证随代码迁入。

完整目录、原路径对应关系、当前功能状态与回滚方式见 [代码位置迁移文档](docs/代码位置迁移.md)。逐文件哈希与路径保存在 [迁移清单](docs/migration/file-map.json)。
