# KNOWVIA 网申投递

本分支保存主流平台投递与企业官网网申，业务目录为 `ai-job-application/`。

| 目录 | 内容 |
| --- | --- |
| `consumer/src` | BOSS、猎聘、实习僧岗位检索与缓存、岗位库检索、批量操作和官网填写入口 |
| `consumer/extension` | 当前 Chrome/Edge 登录态桥接、平台后台读取、官网表单适配及投递跟进 |
| `consumer/server` | 邮箱投递、邮箱绑定、回复元数据及回执服务 |
| `catalog` | 企业官网岗位采集、岗位目录 API、数据库契约和测试 |
| 原工程目录 | 保留的原型与参考实现，按各目录 README 使用 |
| `website/frontend/tests` | 网申与主流平台配套的合成回归 |
| `website/frontend/public/imgs` | 官网使用的品牌与招聘来源图片 |

完整官网的组合入口与公共依赖在 `main`。集成时同步本分支同名目录及配套资源、测试。
`consumer` 是主流平台、官网投递及工作台跟进的共同依赖，按同一版本同步。
根目录的 `package.json` 与 `package-lock.json` 保存本次岗位库新增依赖及配套命令，集成时一并同步。
开发配置参考各模块 `.env.example` 和 README，密钥保存在服务端本地配置。
网申原工程、岗位库与平台助手的运行方法分别见其目录说明。
