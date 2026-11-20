# KNOWVIA 官网与简历工作台

双击「启动预览.cmd」打开 http://127.0.0.1:5186/ 。开发命令为 `npm --prefix zhitu run dev`，构建命令为 `npm --prefix zhitu run build`。

浏览器回归命令为 `npm --prefix zhitu run test:e2e`，使用合成资料和被拦截的测试响应，在独立的 5197 端口验证。Windows 默认使用本机 Edge。

首页 `/` 已迁入白色文字流与可拖动旋转的文字地球。顶部“AI简历优化”进入 `/resume` 的现有上传与优化流程；其余三个功能及登录暂未接入，点击会明确提示。工作台左上角 KNOWVIA Logo 可以返回首页。

当前简历流程为上传 PDF / Word（.docx）、选择现有八套模板、在原编辑器核对和个性化调整、进入独立优化页填写岗位要求、核对匹配依据与优化稿、确认应用后返回编辑器调整样式并导出。左侧同时提供模拟面试和网申投递的待开发入口。

原始文件按原始字节保存在本机浏览器 IndexedDB。编辑与优化稿保留在当前页面内存，刷新或关闭前请导出。既有版本留下的浏览器缓存按原记录保留。PDF 导出使用浏览器打印窗口，请选择保存为 PDF。

界面品牌、浏览器标题和图标统一为 KNOWVIA。为保留既有原始文件和本地缓存，IndexedDB 名称、历史 localStorage 键及后端 workspace 包名仍沿用旧技术标识；不执行存储迁移或数据库更名。当前仍是本地体验，正式 Web 登录、生成授权及部署需按服务端现有合同另行接入，不能直接将本地无鉴权接口暴露到公网。

上传限制为 10 MB，PDF 最多 20 页。文件解析使用 PDF.js 和 Mammoth，识别结果应在编辑器核对。扫描件和正文不足会显示待处理错误。

AI 优化页路径为 `/resume/:id/optimize`，采用岗位原文、匹配分析、简历内容三栏。原稿与优化稿通过同一组岗位要求比较；标签可展开招聘引用、简历引用及理由。“未体现”不等于能力不符合，明确冲突才标红。优化结果在点击“确认并调整样式”后应用，直接返回不会覆盖原稿。支持取消、分析单独重试、版本校验和撤回。真实 AI 服务通过同源接口调用，在 zhitu/.env.local 中设置 `VITE_RESUME_OPTIMIZATION_ENDPOINT=/api/resume/optimize`。供应商密钥由后端管理。

本地 DeepSeek 接口位于 `D:/Xiaochengzi/server/api`，在该目录运行 `pnpm --filter ai-gateway resume:local`。服务端环境文件为 `.env.resume-local`，填写 `DEEPSEEK_API_KEY` 后保存，下一次请求会读取新配置。`DEEPSEEK_BASE_URL` 默认使用 `https://api.deepseek.com`，`DEEPSEEK_MODEL` 为 `deepseek-flash`，对应官方 V4.1 Flash。

本地接口监听 `127.0.0.1:5190`，Vite 通过 `/api/resume` 代理请求。前端 `.env.local` 中的 `RESUME_LOCAL_API_URL` 指定代理目标，默认值为 `http://127.0.0.1:5190`。健康状态可访问 `/api/resume/health`。服务端复用既有 DeepSeek 适配器、岗位知识和结构化结果校验，生成稿随请求返回到页面内存。

结构化建议按原文块、字段、内容及快照哈希定位，支持经历、项目、教育说明、技能、自我评价和自定义模块。建议补充信息单独标红。`POST /api/resume/match` 在优化稿生成后核对两个简历快照与同一份 JD，服务端校验引用必须存在于对应原文。分析失败不影响查看和确认优化稿。分析与草稿均仅驻留会话内存。

本地验证使用合成 PDF/DOCX 和浏览器拦截的 AI 测试响应，测试记录位于 .local-preview/。这些响应仅用于验证界面回填。

简历编辑器及模板来源为 respect-778/zhitu，基准提交为 `6b14602eead665ba1c7f35e6884c3b21a65927be`，保留根目录 MIT 许可。
