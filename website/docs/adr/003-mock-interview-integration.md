# 模拟面试官网接入

日期为 2026-11-09，当前状态为已接入本地官网。

## 背景

官网使用 React、Vite 和 npm Workspaces。已完成本地修改的 DeepInterview 使用 Next.js、Python Agent 和 LiveKit，包含服务端配置读取、Server Actions、会话准备、语音面试与报告。

用户授权将模拟面试接入官网，并提供 `D:/Skills安全备份/2026-11-08` 的技能备份。本次使用其中项目迁移、接口设计与验证流程。备份 README 将整体技能内容安全审计标为待执行，本次仅采用与接入任务直接相关的流程。

## 决定

- 官网 `/interview` 的页面与路由由 `ai-mock-interview/consumer/src/` 提供，官网通过 `@interview/*` 组合入口。
- 面试完整应用通过同源 `/mock-interview/*` 接入，由固定指向 `127.0.0.1:3001` 的代理转发。官网页面使用同源框架承载面试页面，导航、麦克风授权与界面内容归属同一个官网地址。
- Next.js 在官网模式使用 `/mock-interview` basePath 和 `.next-website/` 构建目录。浏览器接口、上传、登录回调与媒体路径使用对应前缀。
- 模拟面试业务源码继续由 `apps/web/` 和 `apps/agent/` 持有。Python API、LiveKit 和 Worker 使用原有服务，官网模块通过同一服务读写会话。
- 模型密钥与 LiveKit 私密凭据由模拟面试服务读取。官网客户端仅获得固定的同源路径和受限的会话访问令牌。

## 运行入口

在统一根目录执行 `npm run dev` 启动官网，执行 `npm run interview:dev` 启动官网模式的面试页面服务。

生产编译使用 `npm run build` 和 `npm run interview:build`。面试生产服务使用 `npm run interview:start`。Vite preview 具备相同的代理路径，外部部署时由网关将 `/mock-interview/*` 转发到面试服务并保留 Host 和 Origin 语义。

Python API、语音 Worker 和 LiveKit 按模拟面试项目的启动方式运行。本地端口依次为 8000、7880，以及面试页面 3001、官网 5186。

## 验证与回滚

官网与面试应用生产构建通过，24 项前端单元测试通过。浏览器验证了官网导航、使用合成简历创建会话、准备摘要、已有报告及服务中断后的重连。登录回调与退出跳转均回到官网同源地址。

客户端构建通过本地真实凭据比对扫描，私密配置路径返回 403/404。手机尺寸验证仍待补验，视口请求为 390px 时工具实际提供 1270px。完整语音通话沿用现有 LiveKit/Worker，本轮浏览器验证覆盖官网接入和会话准备。

迁移前配置与入口源码保存在 `website/.local-preview/interview-integration/baseline.zip`，哈希清单为同目录 `baseline.json`。其中记录了官网和模拟面试源码的当前未提交基线，以及简历和网申业务文件的哈希。

回滚时按清单还原接入前的路由、代理和路径配置，并撤回本次新增的官网接入模块。已有会话继续归属原有 Python API。
