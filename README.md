# offers

<img src="website/frontend/public/imgs/offers-logo.png" alt="offers" width="160" />


offers 是一套 AI 求职与学习工作台。它把简历优化、模拟面试、网申投递和后续学习放在同一个工作流里，帮助求职者把岗位要求转成可以练习和验证的任务。

## 功能

| 模块 | 可以做什么 | 代码分支 |
| --- | --- | --- |
| AI 简历优化 | 导入 PDF 或 Word，编辑模板，按目标岗位或通用标准优化。查看匹配依据，确认修改后导出简历。需要补充真实经历时，可在集成版转入 Agent 学习。 | [简历优化](https://github.com/czczjx04270412-dot/KNOWVIA/tree/codex/ai-resume-optimization) |
| AI 模拟面试 | 结合简历与目标岗位准备语音模拟面试，查看评分和复盘报告。在集成版可将报告和薄弱项带入 Agent 学习。 | [模拟面试](https://github.com/czczjx04270412-dot/KNOWVIA/tree/codex/ai-mock-interview) |
| AI 网申投递 | 搜索企业官网岗位库及浏览器助手接入的 BOSS 直聘、猎聘、实习僧岗位。对已适配的企业官网，可复用投递材料、辅助填写表单并跟进进度。 | [网申投递](https://github.com/czczjx04270412-dot/KNOWVIA/tree/codex/ai-job-application) |
| Agent 学习 | 从简历匹配结果或面试报告发起学习，围绕真实经历、薄弱项和岗位技能逐步练习。学习助手支持文档学习、项目会话、笔记和知识图谱。 | [Agent 学习与集成版](https://github.com/czczjx04270412-dot/KNOWVIA/tree/codex/agent-learning) |
| 我的工作台 | 查看投递跟进、模拟面试和简历记录，管理投递材料、招呼模板、邮箱及模型设置。 | [工作台](https://github.com/czczjx04270412-dot/KNOWVIA/tree/codex/workspace) |
| AI 辅助面试 | 官网保留入口，实时转写、回答建议和截图解题属于规划功能。 | [官网路由](website/frontend/src/app/routes.tsx) |

`main` 提供官网、简历、网申和模拟面试的基础集成版本。`codex/agent-learning` 提供包含 Agent 学习与工作台的集成版本。

## 本地运行

在 Node.js 24 环境运行以下命令。集成版所需的 npm 版本见分支的 `package.json`。

```sh
git clone --branch codex/agent-learning https://github.com/czczjx04270412-dot/KNOWVIA.git offers
cd offers
npm run setup
npm run dev
```

打开 [本地官网](http://127.0.0.1:5186/)。简历与学习使用各自的服务端模型配置，模拟面试需要配置 LiveKit 和语音服务，企业官网岗位库需要单独启动 API。浏览器助手在本机 Chrome 或 Edge 内安装，各平台按实际登录和表单状态提供功能。

- [简历功能与服务说明](ai-resume-optimization/README.md)
- [模拟面试部署说明](ai-mock-interview/README.md)
- [企业官网岗位库运行说明](ai-job-application/catalog/README.md)
- [Agent 学习配置说明](https://github.com/czczjx04270412-dot/KNOWVIA/tree/codex/agent-learning/agent-learning)

## 许可

offers 有权授权的原创代码和文档采用 [offers 非商业源代码许可 1.0](LICENSE)。允许非商业学习、研究、修改和分享。付费服务、商业培训和营利业务内部使用须取得权利人书面许可。转载须保留相应的版权和许可声明。

第三方组件及先前已取得的许可依照各自条款。offers 的原创部分和上游代码可以存在于同一目录，具体以相应代码的权利来源为准。

| 来源 | 许可证与声明 |
| --- | --- |
| respect-778 的智图及相关复用代码 | [原 MIT 版权和许可](LICENSES/MIT-respect-778.txt) |
| 原 BOSS 求职助手 | [上游 MIT 许可证](ai-job-application/LICENSE) |
| DeepInterview | [Apache 2.0 许可证](ai-mock-interview/LICENSE) · [NOTICE](ai-mock-interview/NOTICE) |
