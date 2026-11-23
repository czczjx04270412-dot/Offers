# AI 简历优化

本目录是实际业务源码位置，通过 `src/routes.tsx` 接入 KNOWVIA 本地应用。

| 目录 | 职责 |
| --- | --- |
| `src/pages/` | 导入、选模板、岗位优化、匹配、结果审核与历史列表源码 |
| `src/components/` | 编辑、预览、排版设置、八套模板 |
| `src/api/` | 前端接口和快照校验 |
| `src/lib/` | PDF/Word 解析、原件存储、内容对比和 PDF 导出 |
| `src/store/` | 简历与优化状态 |
| `src/layouts/` | 简历顶部品牌与 AI 操作 |
| `src/types/`、`src/utils/`、`src/hooks/` | 领域类型与辅助逻辑 |

在上级 `D:/knownai` 运行 `npm run dev`，打开 `http://127.0.0.1:5186/resume`。

本地 Fastify 服务位于 `service/`，通过同源 `/api/resume/*` 接入 DeepSeek。根目录 `npm run setup` 安装官网与服务依赖，`npm run dev` 自动检查并启动简历 API。服务端配置位于 `service/server/.env.resume-local`。

完整的启动方式、数据保存现状、接口约束、验证记录和接手待办见 [简历优化交接文档](./简历优化交接文档.md)。
