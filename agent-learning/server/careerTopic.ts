import type { CareerFactGap, CareerQuestion, CareerTask } from './career-types'
import { isExperienceStage, productReviewPolicy, productStages, resumeReviewStages, usesProductReferences } from './careerProduct'

const { careerAgenda, nextGeneralGap } = require('@knowvia/agent-learning/career-agenda') as typeof import('../src/lib/career-agenda.mjs')
export const scopeVersion = 'active-topic-v2' as const
export const maxDirectionFollowups = 4

export function directionFollowupCount(question: CareerQuestion) {
  return question.followups ?? question.productFollowups ?? Number(!!question.generalFollowup)
}
export const prdDocument = /\bPRD\b|产品需求文档/iu
const genericRequirementHint = '回想实际交付给谁的一份产物、一次决策或一次验证。只补充与这项岗位要求相关的事实。'

function requirementHint(label: string, title?: string) {
  const context = title ? `回到「${title}」：` : ''
  if (prdDocument.test(label) || /需求.{0,6}文档/u.test(label)) return context + '打开你写过或改过的一份需求说明，挑一条你亲手定过的流程、异常规则或验收标准。'
  if (/竞品|调研|访谈|用户研究/u.test(label)) return context + '挑一次真实观察，说你看了哪个产品或哪类用户，以及哪项发现改变了你的方案。'
  if (/SQL|数据分析工具/iu.test(label)) return context + '回想一次亲手查数：实际用过哪个工具、看的是什么数据。只用过后台面板也可以直接说。'
  if (/指标|数据|监控|效率|留存|准确率/u.test(label)) return context + '想想后台统计、使用记录或用户反馈里的一个信号。先说你看到了什么，再说它让你优先改了哪个功能。没有精确数字时可以说观察到的现象。'
  if (/协同|协作|推进|交付/u.test(label)) return context + '挑一个交接卡点，例如接口字段、验收方式或交付范围，说清你让双方对齐了哪一件事。'
  if (/原型|交互|流程|设计/u.test(label)) return context + '挑一个页面或步骤，想想用户原先卡在哪里，以及你改了哪条路径或规则。'
  if (/学历|专业|毕业/u.test(label)) return '可以从教育经历中核对专业名称、学历层次或预计毕业时间，只提供和这一条要求有关的信息。'
  return context + `围绕「${label}」，选一个你实际做过的动作。先说当时要解决的问题，再用一个产物或验证结果说明你的参与范围。`
}

export function refreshStoredRequirementHint(task: CareerTask) {
  const question = task.question
  if (question?.kind !== 'requirement' || !question.hints.includes(genericRequirementHint)) return false
  const requirement = task.requirements.find(item => item.id === question.requirementId)
  if (!requirement) return false
  const title = task.document.sections.flatMap((section: any) => section.blocks).find((block: any) => block.blockId === question.blockId)?.title
  question.hints = question.hints.map(hint => hint === genericRequirementHint ? requirementHint(requirement.label, title) : hint)
  return true
}

function rulesForRequirement(label: string) {
  if (prdDocument.test(label) || /需求(?:说明|文档)/u.test(label)) return ['PM-04', 'PM-05', 'PM-06']
  if (/竞品|调研|访谈|用户研究/u.test(label)) return ['PM-02', 'PM-03']
  if (/指标|监控|数据|SQL|留存|转化|效率|准确率/iu.test(label)) return ['PM-08', 'PM-07', 'PM-09']
  if (/流程|原型|交互|画像|规则|设计/u.test(label)) return ['PM-04', 'PM-01', 'PM-07']
  if (/协同|协作|推进|交付/u.test(label)) return ['PM-06', 'PM-05', 'PM-07']
  return ['PM-01', 'PM-07', 'PM-09', 'DEV-02', 'DEV-05', 'OPS-02', 'OPS-07']
}
export function prdContribution(value: string) {
  const statements = value.split(/[\n。！？；;，,]+|但是|但我/u).filter(line => prdDocument.test(line))
  return Math.max(0, ...statements.map(line => {
    if (/(?:没|未|不)(?:有|曾)?(?:实际|亲手|参与|负责)?(?:写|改|编|做|起草|撰写)|只(?:看|读|参加评审)|did not (?:write|edit)|only read/iu.test(line)) return 0
    if (/^(?:由)?(?:团队|同事|产品经理|组长)(?:负责|主导|独立|共同|已|先|来|为|的|编写|撰写|修改|写|改|起草)/u.test(line.trim())) return 0
    if (!/撰写|编写|修改|起草|写过|改过|改了|编制|编撰|(?:写|改)(?:了|过)?\s*(?:PRD|产品需求文档)|\b(?:wrote|authored|edited|revised)\b/iu.test(line)) return 0
    return /主导|独立|主笔|牵头|\b(?:solely|led)\b/iu.test(line) ? 2 : 1
  }))
}

/** Topic selection and generation scope share one server-owned agenda. */
export function topicOf(task: CareerTask, id: string) {
  const gap = task.factGaps?.find(item => item.id === id)
  const requirement = task.requirements.find(item => item.id === id)
  const supplement = task.supplementTopics?.find(item => item.id === id)
  return gap ? { label: gap.description, gap, hardMismatch: false } : requirement ? { label: requirement.label, gap: undefined, hardMismatch: requirement.category === 'HARD' && requirement.priority === 'REQUIRED' && requirement.after.status === 'MISMATCH' } : supplement ? { label: supplement.label, gap: undefined, hardMismatch: false } : undefined
}

function factGapQuestion(task: CareerTask, gap: CareerFactGap): CareerQuestion {
  if (gap.generalReview) {
    const review = gap.generalReview
    const intro = review.productStage === 'position' && task.general?.direction
      ? `先核对「${review.label}」。我会看开头是否写清「${task.general.direction.label}」的目标，以及正文有没有经历可以支撑。\n\n`
      : `接下来看看「${review.label}」。`
    return { requirementId: gap.id, kind: 'fact_gap', factGapId: gap.id, scopeVersion,
      blockId: gap.relatedBlockId || undefined,
      text: review.question ? intro + review.question : `「${review.label}」的原文已有可用依据，我整理了建议的写法。`,
      hints: review.hint ? [review.hint] : [] }
  }
  const block = task.document.sections.flatMap((section: any) => section.blocks).find((item: any) => item.blockId === gap.relatedBlockId)
  const title = block?.title ? `「${block.title.slice(0, 60)}」` : '简历'
  const focus = gap.jobFocus
  if (focus) {
    const artifact = prdDocument.test(focus.jdQuote) && prdDocument.test(gap.description + ' ' + focus.question)
    // Some older snapshots stored several questions in the same gap.
    const shortQuestion = focus.question.split(/(?<=[？?])|[、，,；;](?=[^。！？?]{0,12}(?:哪个|哪些|是否|怎么|如何|什么))/u)[0].trim().replace(/[。]+$/u, '')
    return {
      requirementId: gap.id, kind: 'fact_gap', factGapId: gap.id, scopeVersion,
      ...(gap.relatedBlockId ? { blockId: gap.relatedBlockId } : {}),
      text: `岗位要求「${focus.jdQuote.slice(0, 160)}」。${block?.title ? '回到' + title + '，' : ''}${artifact
        ? '你亲手写过或改过哪份需求文档？先说一份就好。' : /[？?]$/u.test(shortQuestion) ? shortQuestion : shortQuestion + '？'}`,
      hints: [gap.description, ...(artifact ? ['可以回想你写过的需求说明、流程规则或验收条件，再说清当时它是什么材料。'] : [])],
    }
  }
  // The full gap is the generation objective. Keep multi-part requests in optional hints.
  const prompts: Record<CareerFactGap['category'], { topic: string; question: string }> = {
    MISSING_METRIC: { topic: '结果依据', question: '关于这项结果，你能确认的一个数字或交付物是什么？' },
    MISSING_CONTEXT: { topic: '项目背景', question: '当时要解决的一个具体问题是什么？' },
    MISSING_DATE: { topic: '经历时间', question: '这段经历大约发生在什么时候？' },
    MISSING_RESPONSIBILITY: { topic: '个人职责', question: '这项事情中，你亲自完成的一个动作是什么？' },
    OTHER: { topic: '待确认信息', question: '这项信息中，你现在最确定的一点是什么？' },
  }
  const prompt = prompts[gap.category]
  const hint = gap.description.length > 900 ? gap.description.slice(0, 900) + '…' : gap.description
  return { requirementId: gap.id, kind: 'fact_gap', factGapId: gap.id, scopeVersion, ...(gap.relatedBlockId ? { blockId: gap.relatedBlockId } : {}), text: `接下来补充${title}的${prompt.topic}。\n\n${prompt.question}`, hints: ['原分析待核实信息：' + hint, '这是补充经历细节，不代表已有能力不匹配。', '只说真实记得的部分；没有数字也可以说明做法、交付物或验证方式。'] }
}

export function nextQuestion(task: CareerTask, chosenId?: string): CareerQuestion | null {
  const supplement = chosenId && task.supplementTopics?.find(item => item.id === chosenId)
  if (supplement) return { requirementId: supplement.id, kind: 'supplement', scopeVersion, text: '关于这段补充经历，你亲自完成的一个具体动作是什么？', hints: ['可以先说一个真实动作，或你留下的交付物。'] }
  const agenda = careerAgenda(task).filter(item => (!chosenId || item.id === chosenId) && !task.completedRequirementIds.includes(item.id))
  const queued = task.factGaps?.filter(item => agenda.some(topic => topic.kind === 'fact_gap' && topic.id === item.id))
  const gap = task.general && !chosenId ? nextGeneralGap(task) : queued?.find(item => !item.generalReview?.needsReview)
  if (gap?.generalReview?.needsReview) return null
  if (gap) return factGapQuestion(task, gap)
  if (task.guidedAgenda && !chosenId) return null
  const pendingRequirement = agenda.find(item => item.kind === 'requirement'
    && task.requirements.find(requirement => requirement.id === item.id)?.after.status !== 'MATCHED')
  const requirement = task.requirements.find(item => item.id === pendingRequirement?.id)
  if (!requirement) return null
  if (task.jobFocused) {
    const where = requirement.after.evidence.map(evidence => task.targets.find(target => target.blockId === evidence.blockId && ['projects', 'experience'].includes(target.section))).find(Boolean)
    const title = task.document.sections.flatMap((section: any) => section.blocks).find((block: any) => block.blockId === where?.blockId)?.title
    const artifact = prdDocument.test(requirement.label) || /需求.{0,6}文档/.test(requirement.label)
    const question = artifact ? '你亲手写过或改过哪份需求文档？'
      : requirement.category === 'HARD' ? '这项条件在你的简历里有哪一处可以核对？'
      : /竞品|调研|访谈/u.test(requirement.label) ? '哪项观察影响过你的方案？'
      : /指标|数据|监控|效率|留存|准确率/u.test(requirement.label) ? '你看过哪项数据来判断是否需要调整？'
      : /协同|交付|推进/u.test(requirement.label) ? '你促成过哪一个具体的交付决定？'
      : '你留下了哪项和这条要求相关的交付物？'
    return { requirementId: requirement.id, kind: 'requirement', scopeVersion, ...(where ? { blockId: where.blockId } : {}),
      text: `岗位需要「${requirement.label}」。${title ? '回到「' + title + '」，' : ''}${question}`,
      hints: [requirementHint(requirement.label, title)] }
  }
  return { requirementId: requirement.id, kind: 'requirement', scopeVersion, text: `岗位提到了“${requirement.label}”。你能想到一件与它有关、自己实际参与的小事吗？先说当时要解决什么问题就好。`, hints: ['可以从课程作业、实习、个人项目或社团经历中回忆。', '先说自己做过的一个具体动作；没有数字也可以说交付了什么。'] }
}

export function advance(task: CareerTask, requirementId: string) {
  if (!task.completedRequirementIds.includes(requirementId)) task.completedRequirementIds.push(requirementId)
  task.question = nextQuestion(task)
  task.status = task.question ? 'interviewing' : 'closing'
}

export function careerInterviewContext<T extends { blockId: string; body: string }>(task: CareerTask, availableBlocks: T[]) {
  const id = task.question?.requirementId
  const topic = id ? topicOf(task, id) : undefined
  const sameProjectFacts = task.question?.blockId
    ? new Set(task.drafts.filter(draft => draft.status === 'confirmed' && draft.blockId === task.question?.blockId).flatMap(draft => draft.factIds))
    : new Set<string>()
  const facts = task.facts.filter(fact => fact.requirementId === id || sameProjectFacts.has(fact.id))
  const requirement = task.requirements.find(item => item.id === id)
  const focus = topic?.gap?.jobFocus
  const jdQuote = focus?.jdQuote ?? requirement?.jdEvidence
  const direction = task.general?.direction
  const productStage = topic?.gap?.generalReview?.productStage
  const stages = direction && resumeReviewStages(task)
  const skillReview = Boolean(task.question?.kind === 'fact_gap' && stages?.get(task.question.blockId || '') === 'skills')
  const dimension = direction?.dimensions?.find(item => item.id === topic?.gap?.generalReview?.dimensionId)
  const completionCriteria = [
    dimension && '按当前 Wiki 标准核对原文和同段已确认的回答：' + dimension.evidence + '。',
    dimension?.fullEvidence?.length && '按同一次实际案例逐项核对：' + dimension.fullEvidence.join('；') + '。已完成的演练是有效案例，具体观察可以是定性结果。',
    productStage && productStages[productStage].objective,
    !dimension && !productStage && '对经历类目标，和当前要求相关的个人行动，加一项具体结果、交付物或验证，即可整理。',
    '沿用已回答的事实。发现一个仍能明显改善简历表达或补足当前标准的细节时，先自然地追问这一点。',
    direction && task.question?.kind === 'fact_gap' && task.question.blockId && '用户记不清或拒绝补充时，用本段已有的真实证据做有实质价值的整理，或提示可以先跳过。',
    '已有证据足够时出稿（sufficient）。语言、工具、日期按实际需要核实，无须强行展开。用户问术语时先用通俗的话解释。',
  ].filter(Boolean).join(' ')
  const wantedRules = direction?.dimensions ? dimension?.ruleIds ?? [] : task.jobWiki
    ? task.jobWiki.jobScopes.find(scope => scope.quote === jdQuote)?.ruleIds ?? []
    : focus?.ruleIds ?? (requirement ? rulesForRequirement(requirement.label) : [])
  const rules = task.roleRules?.filter(rule => productStage || (skillReview && !dimension) || wantedRules.includes(rule.id)) ?? []
  const rating = task.general?.directionRating
  const directionEvidence = rating?.version === 4 ? rating.assessments
    .filter(item => productStage || item.id === dimension?.id)
    .map(item => ({ criterion: item.label, status: item.after.status, reason: item.after.reason,
      fullEvidence: direction?.dimensions?.find(dimension => dimension.id === item.id)?.fullEvidence,
      evidenceInThisBlock: item.after.evidence.filter(entry => entry.blockId === task.question?.blockId) })) : []
  const pendingDraft = task.drafts.find(draft => draft.status === 'pending' && draft.requirementId === id)
  const citedTurns = new Set(facts.flatMap(fact => fact.evidence.map(evidence => evidence.turnId)))
  const latestAnswer = [...task.messages].reverse().find(message => message.role === 'user' && message.action === 'answer' && (!task.general || message.topicId === id))
  // Legacy assistant wording may already have drifted. Reconstruct the goal from
  // canonical metadata, while retaining saved evidence and all stored history.
  const question = task.question?.scopeVersion ? task.question
    : id ? nextQuestion(task, id) || (topic && task.question ? { ...task.question, text: topic.label, hints: [] } : null) : null
  const references = usesProductReferences(productStage) || skillReview ? availableBlocks.filter(block =>
    block.blockId !== question?.blockId && isExperienceStage(stages?.get(block.blockId))) : []
  const referenceLimit = Math.min(4000, Math.floor(55000 / Math.max(1, references.length)))
  return {
    ...(jdQuote ? { jobDescription: jdQuote } : {}),
    ...(task.jobFocused ? { roleRules: rules, ...(task.jobWiki && { wikiRevision: task.jobWiki.revision }) } : {}),
    ...(direction ? { direction: direction.dimensions
      ? { id: direction.id, label: direction.label, revision: direction.revision, ...(productStage || (skillReview && !dimension) ? { dimensions: direction.dimensions } : { dimension }) }
      : direction, roleRules: direction.dimensions ? rules : task.roleRules } : {}),
    ...(directionEvidence.length > 0 && { directionEvidence }),
    requirements: task.requirements.filter(requirement => requirement.id === id),
    factGaps: task.factGaps?.filter(gap => gap.id === id).map(gap => task.jobWiki && gap.jobFocus
      ? { ...gap, jobFocus: { ...gap.jobFocus, ruleIds: rules.map(rule => rule.id) } } : gap) || [],
    supplementTopics: task.supplementTopics?.filter(supplement => supplement.id === id) || [],
    ...(!task.general && { originalScore: task.originalScore, score: task.score }),
    blocks: question?.blockId ? availableBlocks.filter(block => block.blockId === question.blockId) : availableBlocks, question,
    ...((usesProductReferences(productStage) || skillReview) && { referenceBlocks: skillReview
      ? references.map(block => ({ ...block, body: block.body.slice(0, referenceLimit) })) : references.slice(0, 20) }),
    activeTopic: question && topic ? {
      id, kind: question.kind, objective: topic.label, blockId: question.blockId || null, ...(skillReview && { skillReview: true }),
      ...(task.jobFocused && jdQuote ? { jdQuote, rewritePolicy: '围绕当前待补充项修改对应段落，突出有证据的岗位交付；确有必要时删掉与目标职责无关或重复的内容。其他段落原样保留。只写本人真实做过的工作，省略未实践的工具和个人短板。' } : {}),
      ...(task.general?.direction ? { rewritePolicy: '严格围绕用户选择的方向和当前区块。保留经核对的成果和个人职责边界，用真实交付物、行动或观察说明价值，省略未实践的技术。' } : {}),
      allowedBlockIds: question.blockId ? [question.blockId] : task.targets.map(target => target.blockId),
      completionCriteria,
      progression: '追问只围绕当前目标中仍缺的一点。不得选择、预告或回答下一主题。只有用户确认草稿后服务才切换主题，跳过和没有经历由明确操作处理。',
      ...(productStage && productReviewPolicy(productStage)),
      ...(direction && { followupsRemaining: Math.max(0, maxDirectionFollowups - directionFollowupCount(question)) }),
    } : null,
    messages: task.messages.filter(message => message.role === 'user' && message.action === 'answer' && !message.partial
      && (message === latestAnswer || message.topicId === id && Boolean(id) || citedTurns.has(message.id))),
    facts,
    ...(pendingDraft ? { pendingDraft: { blockId: pendingDraft.blockId, text: pendingDraft.text } } : {}),
    recentQuestions: task.jobFocused || task.general ? task.messages.filter(message => message.role === 'assistant' && !message.partial && message.topicId === id).slice(-5).map(message => message.content) : [],
  }
}
