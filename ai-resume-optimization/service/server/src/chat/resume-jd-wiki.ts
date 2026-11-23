export type ResumeRole = 'product' | 'development' | 'operations';

// Apply only to the current JD quote. Order sets priority when a clause contains
// several signals. Personal qualifications and unsupported domains use the JD itself.
const directOnly = /学历|专业优先|本科|硕士|博士|(?:到岗|出勤|实习周期|实习时长|实习期限)|每周.{0,12}天|(?:训练|预训练|微调|语料).{0,10}(?:数据|样本|平台)|(?:数据|样本).{0,8}(?:训练|标注|语料)|(?:training|fine.tuning).{0,16}(?:data|corpus)|degree|days per week/iu;
const routes: Record<ResumeRole, ReadonlyArray<readonly [RegExp, readonly string[]]>> = {
  product: [
    [/\bPRD\b|需求.{0,4}(?:文档|说明)|产品文档/iu, ['PM-04', 'PM-05']],
    [/RAG|Agent|大模型|AI.{0,12}(?:评测|体验|应用)|模型.{0,6}(?:效果|方案)/iu, ['PM-10', 'PM-07']],
    [/访谈|调研|竞品|用户研究|customer research/iu, ['PM-02', 'PM-03']],
    [/指标|数据质量|数据分析|看板|转化|留存|实验|监控|准确率|SQL|metric/iu, ['PM-08', 'PM-07']],
    [/权限|异常|流程|原型|交互|规则|产品设计|原型设计|prototype/iu, ['PM-04', 'PM-01']],
    [/验收|验证|测试|上线|交付|采用|复盘|迭代/u, ['PM-07', 'PM-05']],
    [/用户.{0,10}(?:反馈|痛点|体验|需求)|需求分析|需求整理/u, ['PM-01', 'PM-02']],
    [/推动|推进|协作|协调|分工/u, ['PM-06', 'PM-05']],
  ],
  development: [
    [/RAG|Agent|Prompt|模型|工具调用|Skill\/Tool|评测/iu, ['DEV-10', 'DEV-03']],
    [/延迟|吞吐|性能|容量|并发|成本|latency|performance/iu, ['DEV-05', 'DEV-06']],
    [/测试|回归|正确性|用例|test/iu, ['DEV-06', 'DEV-07']],
    [/故障|异常|事务|一致性|鉴权|兼容|崩溃|调试/u, ['DEV-04', 'DEV-06']],
    [/语言|编程|Golang|Java|Python|TypeScript|Spring|SQL|React|Vue|C\+\+/iu, ['DEV-08', 'DEV-03']],
    [/接口|组件|服务开发|功能开发|数据模型|实现|开发模块|endpoint/iu, ['DEV-02', 'DEV-03']],
    [/部署|交付|上线|联调|可运行/u, ['DEV-07', 'DEV-06']],
  ],
  operations: [
    [/复盘|优化策略|总结经验/u, ['OPS-09', 'OPS-05']],
    [/转化|播放量|曝光|SQL|指标|口径|GMV|归因|留存|支付|成本|分析/iu, ['OPS-04', 'OPS-05']],
    [/产物|反馈处理|教程|交付/u, ['OPS-07', 'OPS-09']],
    [/触达|选题|发布|投放|推广|活动执行|招募|社群|履约/u, ['OPS-03', 'OPS-02']],
    [/用户分层|业务目标|目标用户/u, ['OPS-01', 'OPS-03']],
  ],
};

export function jdQuotes(jd: string): string[] {
  return [...new Set(jd.split(/[\r\n。！？；;]+|[，,](?=\s*(?:参与|负责|协助|开展|具备|熟悉|了解|能够))/u)
    .map(quote => quote.trim()).filter(Boolean))];
}

export function jdWikiRuleIds(roles: readonly ResumeRole[], quote: string, containingClauses: string[]): readonly string[] {
  if (directOnly.test(quote) || containingClauses.some(clause => directOnly.test(clause))) return [];
  const matches = roles.map(role => routes[role].filter(([trigger]) => trigger.test(quote)).map(([, ids]) => ids)).filter(rules => rules.length);
  // An ambiguous clause uses its literal JD evidence until it identifies one family.
  if (matches.length !== 1) return [];
  const rules = matches[0]!;
  return [...new Set([...rules.map(ids => ids[0]!), ...rules[0]!])].slice(0, 2);
}
