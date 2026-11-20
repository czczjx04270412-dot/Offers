export const resumeDirectionGroups = [
  { role: 'product', label: '产品', directions: [
    ['consumer', 'C 端产品', 'C 端与用户体验产品'],
    ['consumer-ai', 'C 端 AI 应用产品', 'C 端与用户体验产品', 'AI 应用产品'],
    ['business', 'B 端产品', 'B 端与企业流程产品'],
    ['business-ai', 'B 端 AI 应用产品', 'B 端与企业流程产品', 'AI 应用产品'],
    ['growth-product', '增长与商业化产品', '增长与商业化产品'],
    ['data-product', '数据产品', '数据产品'],
    ['platform', '平台与技术产品', '平台与技术产品'],
  ] },
  { role: 'development', label: '开发', directions: [
    ['frontend', '前端开发', '前端开发'],
    ['backend', '后端开发', '后端开发'],
    ['fullstack', '全栈开发', '全栈开发'],
    ['client', '客户端与移动端开发', '客户端与移动端'],
    ['agent', 'Agent 开发', 'AI 应用开发'],
    ['ai-development', 'AI 应用开发', 'AI 应用开发'],
  ] },
  { role: 'operations', label: '运营', directions: [
    ['content', '内容与新媒体运营', '内容与新媒体运营'],
    ['commerce', '电商与商家运营', '电商与商家运营'],
    ['product-ops', '产品运营', '产品运营'],
    ['community', '用户与社群运营', '用户与社群运营'],
    ['events', '活动运营', '活动运营'],
    ['data-ops', '数据运营', '数据运营'],
    ['acquisition', '增长与投放运营', '增长与投放运营'],
  ] },
]

export const resumeDirections = resumeDirectionGroups.flatMap(({ role, directions }) =>
  directions.map(([id, label, reference, additional]) =>
    ({ role, id, label, references: additional ? [reference, additional] : [reference] })))
