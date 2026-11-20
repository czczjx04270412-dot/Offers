# KNOWVIA 迁移状态

- 更新日期为 2026-11-09。
- 统一根目录为 `D:/knownai`，分支为 `codex/knowvia-modules`。
- 官网源码为 `website/frontend/src/modules/website/`。
- 简历业务源码为独立的 `ai-resume-optimization/src/`，共 115 个文件。
- 原有 `ai-job-application/` 保持独立，310 个可见文件的哈希核对一致。
- `ai-mock-interview/` 为 DeepInterview 独立工程，官网接入模块位于 `consumer/src/`。
- 当前状态为迁移完成，三处确认的旧副本已归档并删除。

## 已验证

- 源工程构建通过，原浏览器回归通过 23/23。
- 最终 Workspaces `npm run setup` 通过，安装 324 个包。依赖版本与原锁文件一致。
- 最终 `npm run build` 通过。
- 最终 `npm run test:e2e -- --reporter=line` 通过 26/26。
- 官网和简历模块解析到同一 React 实例。
- 148 个原前端文件全部有新位置，目标缺失数为 0。
- 5186 页面返回 200，本地运行入口来自 `D:/knownai/node_modules`。
- 浏览器已验证首页进入简历上传页并返回，当前预览标签已保留。

## 当前边界

前端 API 使用既有同源 `/api/resume/*`，代理默认为 5190。真实模型、认证、额度、数据库和支付接入属于后续服务端阶段。测试使用合成文件与被拦截的 AI 响应。

原件使用原有浏览器 IndexedDB 标识。编辑稿和优化结果驻留页面内存，完成编辑后需导出。

## 清理与回滚

用户已授权迁移成功后删除确认的重复旧工程。归档在 `.local-preview/cleanup-backups/`，每份有完整性校验和文件哈希清单。清理状态以该目录 `manifest.json` 为准。

## 下一步

按用户后续任务接入服务端。目录映射与删除范围见统一根目录 `代码位置迁移.md`。

## 模拟面试接入

当前状态为已接入本地官网。官网入口为 `/interview`，面试应用通过同源 `/mock-interview/*` 接入，使用独立 Next.js 服务与原 Python/LiveKit 服务。

接入前官网构建通过。源码与配置基线位于 `website/.local-preview/interview-integration/baseline.zip`，哈希清单包含 27 个入口与配置文件，以及 137 个简历、网申业务文件。

接口与运行边界见 `../adr/003-mock-interview-integration.md`。

- `npm run build` 和 `npm run interview:build` 通过，面试前端单元测试 24/24 通过。
- 官网 E2E 用例收集 71 项成功。本轮使用浏览器验证导航、合成会话创建、准备摘要、历史报告和中断重连。
- `.env` 和私密源码访问边界验证通过，客户端真实凭据匹配数为 0。
- 官网原有简历业务文件哈希一致。网申模块另有 7 个文件在操作期间发生并行更新，保留其当前内容并重新验证官网构建。
- 手机 390px 验证待补验，工具实际返回宽度为 1270px。完整语音通话本轮未重跑。
- 浏览器预览为 `website/.local-preview/interview-integration/portal-desktop.png`，HTTP 与凭据验证回执位于同目录。

下一步可从官网首页进入 AI模拟面试进行实际语音体验。开发环境重启时同时运行 `npm run interview:dev` 与原有面试后台服务。
