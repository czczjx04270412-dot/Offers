const agentTerm = /(?<![a-z])agents?(?![a-z])|智能体/i
const developmentTerm = /开发|研发|工程师|程序员|算法|developer|engineer|development/i

export function isAgentDevelopmentSearch(keyword: string): boolean {
  const text = keyword.normalize('NFKC')
  return agentTerm.test(text) && developmentTerm.test(text)
}

export function agentSearchKeyword(keyword: string): string {
  return isAgentDevelopmentSearch(keyword) ? 'Agent' : keyword.trim()
}

const businessRole = /运营|产品经理|产品助理|产品实习|销售(?:开发|工程师)?|人力|行政|财务|会计|市场开发|渠道开发|商务拓展|营销|GTM/i
const roleTerms = new RegExp(`${businessRole.source}|${developmentTerm.source}`, 'gi')
const usingAgentTool = /(?:使用|运用|借助|利用).{0,12}(?:agents?\b|智能体)\s*(?:工具|辅助|完成|进行|编写|开发)|熟练使用|至少会|会使用|辅助学习|AI\s*Coding\s*Agent|AI编程助手|编程辅助/i
type AgentMatch = { state: 'matched'; evidence: string } | { state: 'unconfirmed' | 'excluded' }

export function bossAgentDevelopmentMatch(job: { title: string; description: string }): AgentMatch {
  const title = job.title.normalize('NFKC')
  // A domain qualifier can precede the role ("运营平台后端工程师") or follow it in parentheses.
  const primary = title.replace(/\([^()]*\)|【[^】]*】|\[[^\]]*\]/g, ' ').split(/\s*[-—·]\s*/)[0]
  const role = primary.match(roleTerms)?.at(-1) ?? title.match(roleTerms)?.at(-1)
  if (role && businessRole.test(role)) return { state: 'excluded' }
  if (role && agentTerm.test(title) && !usingAgentTool.test(title)
    && !/(?:测试|运维|技术支持|售前)工程师/.test(primary)) return { state: 'matched', evidence: job.title }

  const evidence = findAgentResponsibility(job.description, /[。；;，,\n]+/, sentence =>
    !usingAgentTool.test(sentence)
    && /开发|研发|搭建|构建|实现|编排|工程化|维护|develop(?:ing|ment)?|build(?:ing)?|implement(?:ing)?|maintain(?:ing)?/i.test(sentence))
  return evidence ? { state: 'matched', evidence } : { state: 'unconfirmed' }
}

function findAgentResponsibility(description: string, separator: RegExp, matches: (sentence: string) => boolean): string | undefined {
  const responsibilitiesStart = description.search(/(?:岗位|工作|职位|核心|主要)(?:职责|内容)|职责描述|你将(?:负责|参与)/)
  let responsibilities = responsibilitiesStart >= 0 ? description.slice(responsibilitiesStart) : description
  const requirementsStart = responsibilities.search(/任职(?:要求|资格|条件)|岗位要求|职位要求|基本要求|能力要求|加分项|技能要求/)
  if (requirementsStart >= 0) responsibilities = responsibilities.slice(0, requirementsStart)
  const sentences = responsibilities.split(separator).map(value => value.trim()).filter(Boolean)
  const evidence = sentences.find(sentence => agentTerm.test(sentence) && matches(sentence))
  if (!evidence) return undefined
  const match = evidence.search(agentTerm)
  const start = Math.max(0, match - 28)
  const excerpt = evidence.slice(start, start + 100)
  return `${start ? '…' : ''}${excerpt}${start + 100 < evidence.length ? '…' : ''}`
}

export function agentDevelopmentEvidence(job: { title: string; description: string }, keyword: string): string | undefined {
  if (!isAgentDevelopmentSearch(keyword)) return undefined
  const developerTitle = developmentTerm.test(job.title)
  if (developerTitle && agentTerm.test(job.title)) return job.title
  if (!developerTitle && /产品|运营|销售|人力|行政|财务|会计|市场/.test(job.title)) return undefined
  return findAgentResponsibility(job.description, /[。；;\n]+/, sentence =>
    !/熟练使用|至少会|会使用|辅助学习|AI\s*Coding\s*Agent|AI编程助手|编程辅助/i.test(sentence)
    && (developerTitle || /开发|研发|搭建|构建|实现|编排|工程化/.test(sentence)))
}
