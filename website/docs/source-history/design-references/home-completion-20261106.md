# KNOWVIA 首页首屏以下补全记录

日期：2026-11-06。此次为现有首页的延续：保留已确认的白底、蓝灰色、词流与旋转词球，以及现有品牌和导航行为；不建立新的视觉身份。

## 参考来源与用途

| 官方来源 | 实际查看范围 | 本次采用 |
| --- | --- | --- |
| [求职方舟](https://www.qiuzhifangzhou.com/doc/about/) | 官方介绍文档；动态首页未在无头浏览器中成功呈现 | 求职产品的模块组织与信息分类 |
| [Wonsulting](https://www.wonsulting.com/) | 官方首页及工具展示结构 | 工具展示与分区节奏 |
| [Springboard](https://www.springboard.com/) | 官方页面提取内容；浏览器访问受阻 | 流程说明与常见问题的组织方式 |

仅参考信息结构；未复制统计数字、效果承诺、介绍文案或外部图片资产。现有 KNOWVIA 页面是视觉依据。

## 实现与内容边界

- `zhitu/src/pages/Home/index.tsx` 在原有首屏后挂载 `HomeContent`，新增 `HomeContent.tsx` 与 `HomeContent.module.less`。原有首页样式和 `WordGlobe` 未改动。
- 新增四个工具展示标签、标注“界面示意”的简历编辑器示意、四步简历流程、求职资源、常见问题、关于和静态页脚。工具标签支持左右方向键、Home、End；只切换展示，不进入业务流程。
- 介绍、正文、步骤说明、资源内容、FAQ 答案和关于介绍保留为空，通过 `data-copy-slot` 标识待补位置；保留栏目标题、功能名称及流程标签。其他工具展示使用静态图标，没有虚构可用功能。
- 原有导航目的地与行为保持一致；新增资源和页脚文字均为静态内容，没有新增跳转。无后端、API、鉴权、路由或外部资产变更。
- 延续现有留白和蓝灰色层次；桌面工具区双栏、移动端单栏，流程和工具标签在窄屏改为两列。未创建或修改 `DESIGN.md`、`PRODUCT.md` 或设计侧车文件。

## 本次验证

- `npm run build` 通过，保留既有分包体积警告。
- `npm run test:e2e -- --reporter=line`：23/23 通过，覆盖既有首页交互与简历回归流程。
- 1440×1000、1366×768、390×844 三组首屏 before/final 截图像素及文件哈希一致；最终布局记录无横向溢出、无浏览器错误。完整截图位于 `.local-preview/home-completion/final/desktop-full.png`、`laptop-full.png`、`mobile-full.png`。
- 独立完成审查结论为可交付，无实质问题；设计检测器返回 `[]`。
- 以上为本地构建、浏览器和展示验证；未部署，也未新增真实付费模型调用。

## 运行目录与回退

实际仓库根目录是 `D:/Xiaochengzi/website/resume`。请从 `D:/Xiaochengzi/website/resume/zhitu` 运行 npm 命令。`D:/官网优化` 是目录联接别名；从该别名启动 npm 曾导致 Vite 根目录与产物路径不一致及 `main.tsx` 解析失败，切换到实际路径后恢复，无需修改代码或配置。

仅回退本次首页补全时：用 `.local-preview/home-completion/before/index.tsx` 恢复 `zhitu/src/pages/Home/index.tsx`，再移除本次新增的 `HomeContent.tsx` 与 `HomeContent.module.less`。基线 `index.module.less` 亦有备份，但本次未改动它。保留所有其他既有未提交工作，不重置仓库。
