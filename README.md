# KNOWVIA 我的工作台

工作台源码位于根目录 `workspace/`，沿用 KNOWVIA 的布局、导航、配色和公共状态。

| 目录 | 内容 |
| --- | --- |
| `workspace/src` | 工作台导航、投递跟进、邮箱、简历优化和模拟面试历史 |
| `workspace/src/adapters` | 简历、面试、平台跟进及邮箱数据适配 |
| `website/frontend/tests` | 工作台、平台跟进及扩展合成回归 |
| `website/frontend/public/imgs` | 品牌与平台图片 |

官网组合入口位于 `main` 的 `website/frontend/src/app`，工作台通过 `@workspace` 接入。
平台读取与邮箱后端依赖 `codex/ai-job-application` 的当前 `consumer`，简历和面试历史
分别复用对应模块。集成时同步工作台目录、网申共同依赖、官网组合入口和配套资源。
在完整官网执行 `npm run build`，工作台回归执行
`npm run test:e2e -- workspace.spec.ts followup.spec.ts followup-extension.spec.ts`。
工作台实现与交接说明见 `workspace/README.md`。
