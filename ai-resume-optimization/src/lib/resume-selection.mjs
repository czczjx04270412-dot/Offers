// Select from the confirmed BODY fields only. The editor uses all other fields
// (including item IDs, visibility, and source attachment metadata) for apply/undo.
const defaultBudget = 2300
const bullet = /^\s*(?:[-*+]\s+|[•●▪]\s*|\d{1,2}[)）、]\s*|\d{1,2}\.\s+|[（(]\d{1,2}[）)]\s*)/
const courseLabel = /^((?:(?:主修|核心|主要|相关|专业|所学)课程|课程|(?:relevant )?coursework)\s*[：:]\s*)(.+)$/i
const continued = /^(?:其中|上述|该项|该结果|这一|这些|其余|分别|因此|最终|结果为|由此|为此|前者|后者|仅|不含|不包括|并未|尚未|尚无|未上线|未验证|但|而非|相比|团队整体|this\b|these\b|as a result|however\b|of these)/i
const resultWithoutActor = /^(?:(?:转化率|完成率|使用率|准确率|留存率|覆盖率|满意度|成本|耗时|延迟|效率|时长)(?:由|从|达|约|为|提升|提高|降低|下降|减少|缩短)|(?:共计|合计|累计|提升|提高|减少|缩短|下降|节省|increased by|decreased by)\s*[\d约超过])/i
const personalLimit = /(?:我|本人|个人)(?:仅|只)|my contribution was limited/i
const qualification = /^(?:(?:注意|注|说明|备注|限制|前提|补充说明|统计口径|note|caveat|limitation)\s*[：:]|(?:该|本次|这些|此|上述)(?:项?数据|数字|指标|统计|结果|结论)|(?:实际|线上|生产|真实).{0,12}(?:未|没有)|(?:数据|结果|样本|测试|指标|数字).{0,8}(?:只|仅|局限)|(?:only|limited to|not verified|in simulation)\b)/i
const independentAction = /^(?:(?:我|本人|团队|小组)(?!仅|只)|(?:独立|共同)?(?:参与|负责|协助|编写|开展|重新|整理|核对|设计|开发|检查|复查|验证|记录|实现|建立|推进|完成|协调|交付|优化|搭建|策划|分析|跟进|访谈|维护)|(?:I|We|Built|Designed|Implemented|Tested)\b)/i
const newSentence = /(?<=[。！？])(?=[^\s”’」』】）])|(?<=[；;])\s*(?=(?:我|本人|团队|小组)(?:负责|仅|只|完成|参与|开展|开发|编写|设计))|(?<=[.!?])\s+(?=(?:I|We|Our team|Built|Designed|Implemented|Developed|Led|Tested)\b)/u
const actor = /(?:负责|参与|协助|跟进|访谈|分析|设计|实现|验证|交付|开发|编写|复核|梳理|整理|built|implemented|tested|led|contributed|assisted)/i
const generic = /(?:性格开朗|吃苦耐劳|抗压能力强|学习能力强|听从安排|认真负责|积极向上|日常沟通|hard.?working|team player)/i
const sectionWeight = { projects: 17, experience: 17, custom: 7, skills: 5, education: 4, selfEvaluation: -6 }
const limits = { projects: 4, experience: 5, custom: 4, skills: 7, education: 4, selfEvaluation: 2 }
const common = new Set(['负责', '要求', '工作', '优先', '能力', '参与', '进行', '以及', '相关', '具有', '具备', '熟悉', '了解', '我们', '的工', '的能', 'the', 'and', 'with', 'will', 'for', 'our', 'are', 'you', 'work'])

function terms(value) {
  const result = new Set()
  for (const match of (value || '').normalize('NFKC').toLowerCase().matchAll(/[\p{Script=Han}]+|[a-z][a-z0-9+#.-]*/gu)) {
    const word = match[0]
    if (/^[a-z]/.test(word)) result.add(word.replace(/[.-]+$/, ''))
    else {
      for (let i = 1; i < word.length; i++) result.add(word.slice(i - 1, i + 1))
    }
  }
  return result
}

function overlap(words, reference) {
  let score = 0
  for (const word of words) {
    if (reference.has(word) && !common.has(word)) score += /^[a-z]/.test(word) ? 2 : 1
  }
  return score
}

const size = value => typeof value === 'string' ? value.replace(/\s/g, '').length : 0
const keyOf = value => value.normalize('NFKC').toLowerCase().replace(/[*\x60]/g, '')
  .replace(/^(?:项目职责|工作职责|主要职责|个人职责|专业技能|自我评价|项目成果)\s*:\s*/, '')
  .replace(/^(?:我|本人)(?=负责|参与|协助|编写|复核|访谈|分析|设计|实现|验证|开发|整理)/, '')
  .replace(/[\s。.!?;；,，]+$/, '').replace(/\s+/g, ' ').trim()
const list = value => Array.isArray(value) ? value : []

export function formatEvidenceText(value) {
  return value.replace(/<\/?(?:br|p|div|ul|ol|li|strong|em|span)\b[^>]*>/giu, ' ')
    .replace(/^[ \t]*(?:[-*+]\s+|[•●▪]\s*)/gmu, '')
    .replace(/\*\*|__|\x60/g, '').replace(/\s+/gu, ' ').trim()
}

// A wrapped line, heading or qualification is part of its claim. In particular
// a personal contribution must stay attached to an attributed team result.
function claims(body) {
  const parts = []
  const normalized = body.includes('\n') ? body : body.replace(/\\n/g, '\n')
  // Markdown tables and fenced blocks cannot be pruned line by line.
  if (/^\s*(?:\x60{3}|~{3}|\|.*\|)/m.test(normalized)) return [body]
  for (const line of normalized.split(/\r?\n/)) {
    // Imported Word bullets sometimes include both their marker and text in one bold span.
    const listLine = line.replace(/^\s*\*\*([•●▪][^*]+)\*\*\s*$/, '$1')
    const content = listLine.replace(bullet, '').trim().replace(/\*\*[ \t]+(https?:\/\/[^\s*]+)[ \t]*\*\*/g, '$1')
    if (!content) continue
    const explicit = bullet.test(listLine)
    const sentences = (explicit && size(content) < 240) || courseLabel.test(content) || /\*\*|__|\x60/.test(content)
      ? [content]
      : content.split(newSentence)
    for (const [i, sentence] of sentences.entries()) {
      const previous = parts.at(-1)
      const lead = sentence.replace(/[*_\x60]/g, '')
      const scope = personalLimit.test(lead) && /(?:团队|小组|共同|整体|team)/i.test(previous || '') && !personalLimit.test(previous)
      // Unknown prose after a metric may describe its denominator, attribution
      // or test conditions. Keep it until an independent action/list item starts.
      const metricContinuation = previous && /\d/.test(previous) && (!explicit || i > 0) && !independentAction.test(lead) && !generic.test(lead)
      if (previous && (/[:：，,（(]\**$/.test(previous) || continued.test(lead) || qualification.test(lead) || metricContinuation || resultWithoutActor.test(lead) || scope || (!explicit && i === 0 && /^\s{2,}/.test(line)))) {
        const separator = i === 0 ? '\n' : /[.!?]$/.test(previous) ? ' ' : ''
        parts[parts.length - 1] += separator + sentence
      } else parts.push(sentence)
    }
  }
  return parts
}

function courseNames(value) {
  const names = []
  let depth = 0, start = 0
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === '(' || ch === '（') depth++
    if (ch === ')' || ch === '）') depth = Math.max(0, depth - 1)
    if (!depth && '、,，;；'.includes(ch)) {
      names.push(value.slice(start, i).trim())
      start = i + 1
    }
  }
  names.push(value.slice(start).replace(/[。.]$/, '').trim())
  return names.filter(Boolean)
}

function selectCourses(text, structuredCourses, jd) {
  const match = text.match(courseLabel)
  if (!match) return structuredCourses.size && courseNames(text).every(name => structuredCourses.has(keyOf(name))) ? '' : text
  if (/[。!?！？\n]/.test(match[2].replace(/[。.]$/, ''))) return text
  const existing = new Set(structuredCourses)
  const original = courseNames(match[2])
  const unique = original.filter(name => {
    const key = keyOf(name)
    if (existing.has(key)) return false
    existing.add(key)
    return true
  })
  const ranked = unique.map((name, index) => ({ name, index, score: overlap(terms(name), jd) }))
  const relevant = ranked.filter(course => course.score > 0)
  const selected = (relevant.length ? relevant : ranked).sort((a, b) => b.score - a.score).slice(0, 4)
    .sort((a, b) => a.index - b.index).map(course => course.name)
  if (!selected.length) return ''
  return selected.length === original.length ? text : match[1] + selected.join('、')
}

function groupsOf(resume) {
  const groups = []
  const structuredCourses = new Set()
  const disabled = new Set(list(resume.menuSections).filter(section => section?.enabled === false).map(section => section.id))
  const info = resume.basic || {}
  let fixedSize = ['name', 'title', 'email', 'phone', 'location', 'age', 'birthDate', 'employementStatus'].reduce((n, key) => n + size(info[key]), 0)
  for (const field of list(info.customFields)) if (field?.visible !== false) fixedSize += size(field?.label) + size(field?.value)
  for (const section of list(resume.menuSections)) if (section?.enabled !== false) fixedSize += size(section?.title)

  function add(owner, field, kind, section, headerKeys) {
    if (!owner || owner.visible === false || disabled.has(section)) return
    const header = headerKeys.map(key => typeof owner[key] === 'string' ? owner[key] : '').join(' ')
    fixedSize += size(header)
    if (kind === 'education' && typeof owner.courses === 'string') {
      for (const name of courseNames(owner.courses)) structuredCourses.add(keyOf(name))
    }
    const original = owner[field]
    if (typeof original === 'string' && original.trim()) groups.push({ owner, field, kind, header, original, kept: [] })
  }
  for (const item of list(resume.experience)) add(item, 'details', 'experience', 'experience', ['company', 'position', 'date'])
  for (const item of list(resume.projects)) add(item, 'description', 'projects', 'projects', ['name', 'role', 'date', 'linkLabel'])
  for (const item of list(resume.education)) add(item, 'description', 'education', 'education', ['school', 'major', 'degree', 'startDate', 'endDate', 'gpa', 'courses'])
  for (const [section, items] of Object.entries(resume.customData || {})) {
    for (const item of list(items)) add(item, 'description', 'custom', section, ['title', 'subtitle', 'dateRange'])
  }
  add(resume, 'skillContent', 'skills', 'skills', [])
  add(resume, 'selfEvaluationContent', 'selfEvaluation', 'selfEvaluation', [])
  return { groups, fixedSize, structuredCourses }
}

export function compactResume(resume, options = {}) {
  const result = structuredClone(resume)
  const { groups, fixedSize, structuredCourses } = groupsOf(result)
  const jd = terms(options.jobDescription || '')
  const evidenceWords = terms(list(options.evidence).join('\n'))
  const evidenceKeys = new Set(list(options.evidence).map(keyOf))
  const priorityKeys = [...new Set(list(options.priorityEvidence).map(formatEvidenceText).filter(Boolean))]
  const budget = Number.isFinite(options.budget) ? Math.max(0, options.budget) : defaultBudget
  const candidates = []
  for (const group of groups) {
    const headerMatch = Math.min(6, overlap(terms(group.header), jd))
    const pieces = claims(group.original)
    group.originalCount = pieces.length
    for (const [index, piece] of pieces.entries()) {
      const text = group.kind === 'education' ? selectCourses(piece, structuredCourses, jd) : piece
      if (!text) continue
      const key = keyOf(text)
      const words = terms(text)
      const score = sectionWeight[group.kind] + headerMatch
        + Math.min(8, overlap(words, jd)) * 4
        + Math.min(6, overlap(words, evidenceWords)) * 2
        + (evidenceKeys.has(key) ? 16 : 0)
        + (actor.test(text) ? 5 : 0) + (/\d/.test(text) ? 6 : 0)
        - (generic.test(text) ? 10 : 0)
      const normalized = formatEvidenceText(text)
      const supported = priorityKeys.filter(quote => normalized.includes(quote))
      const candidate = { group, index, key, text, edited: text !== piece, score, cost: size(text) + 1, supported }
      candidates.push(candidate)
    }
  }

  const seen = new Set()
  const covered = new Set()
  let remaining = budget - fixedSize
  function keep(candidate) {
    seen.add(candidate.key)
    for (const quote of candidate.supported) covered.add(quote)
    // A skills or summary sentence can repeat one action from a longer
    // project bullet. Remember those complete sentences without truncating it.
    for (const sentence of candidate.text.split(/[。！？\n]+/)) {
      if (size(sentence) >= 6) seen.add(keyOf(sentence))
    }
    candidate.group.kept.push(candidate)
    remaining -= candidate.cost
  }
  const ranked = candidates.sort((a, b) => b.score - a.score || a.index - b.index)
  // Keep a complete piece of the strongest project and experience even when a
  // very small print budget cannot contain an indivisible claim.
  for (const kind of ['experience', 'projects', 'skills']) {
    if (kind === 'skills' && !options.priorityEvidence?.length) continue
    const eligible = ranked.filter(c => c.group.kind === kind && !seen.has(c.key))
    const first = (kind === 'skills' && eligible.find(c => c.supported.length && c.cost <= remaining)) || eligible.find(c => c.cost <= remaining) ||
      (kind === 'skills' ? undefined : eligible[0])
    if (first) keep(first)
  }
  // Preserve distinct scored evidence before filling the remaining space by relevance.
  // The usual bullet caps apply to optional text. Scored evidence still has to fit.
  for (const candidate of [...ranked].sort((a, b) => b.supported.length / b.cost - a.supported.length / a.cost)) {
    if (!seen.has(candidate.key) && candidate.cost <= remaining && candidate.supported.some(quote => !covered.has(quote))) keep(candidate)
  }
  for (const candidate of ranked) {
    if (seen.has(candidate.key) || candidate.group.kept.length >= limits[candidate.group.kind]) continue
    if (candidate.cost <= remaining) keep(candidate)
  }
  for (const group of groups) {
    const kept = group.kept.sort((a, b) => a.index - b.index)
    const multiPoint = group.kind === 'projects' && kept.length >= 3 && !bullet.test(group.original.trimStart())
    if (kept.length === group.originalCount && !multiPoint && !kept.some(c => c.edited)) continue
    const isBulletList = kept.length > 1 && ['projects', 'experience', 'skills', 'selfEvaluation', 'custom'].includes(group.kind)
    group.owner[group.field] = kept.map(c => isBulletList ? '- ' + c.text.replace(/\n/g, '\n  ') : c.text).join('\n')
  }
  return result
}

export function compactCareerResume(task, resume, budget) {
  const confirmed = new Set(list(task.drafts).filter(draft => draft.status === 'confirmed').flatMap(draft => list(draft.factIds)))
  const evidence = [
    ...list(task.changes).flatMap(change => list(change.evidence).map(item => item.quote)),
    ...list(task.facts).filter(fact => confirmed.has(fact.id)).map(fact => fact.text),
    ...list(task.requirements).filter(row => ['MATCHED', 'PARTIAL'].includes(row.after?.status))
      .flatMap(row => list(row.after.evidence).map(item => item.quote)),
  ].filter(text => typeof text === 'string')
  const priorityEvidence = list(task.requirements).filter(row => row.priority === 'REQUIRED' && ['MATCHED', 'PARTIAL'].includes(row.after?.status))
    .flatMap(row => list(row.after.evidence).map(item => item.quote)).filter(text => typeof text === 'string')
  const direction = task.general?.direction
  const relevance = direction ? [direction.label, ...direction.guidance].join('\n') : task.jobDescription
  const delivery = direction && resume.basic
    ? { ...resume, basic: { ...resume.basic, title: `求职方向 · ${direction.label}` } }
    : resume
  return compactResume(delivery, { jobDescription: relevance, evidence, priorityEvidence, budget })
}
