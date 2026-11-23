import type { CareerFactGap, CareerTarget, CareerTask, ProductReviewStage } from './career-types'

export const productStages = {
  position: {
    label: '求职定位',
    objective: '对照所选方向核对求职定位，用一段代表性经历支撑定位，明确能承担的产品工作。',
    question: '如果招聘方只先读一个案例，你最希望用哪段经历来证明你适合这个方向？',
    hint: '可以选你最熟悉的一个项目。先说项目名即可。',
  },
  education: {
    label: '教育经历',
    objective: '按已有材料核对院校、学历、专业和时间。只保留真实、有价值的信息。',
    question: '',
    hint: '',
  },
  experience: {
    label: '实习经历',
    objective: '说明实际需求、本人负责的方案或交付、验证结果或反馈；区分本人和团队职责。',
    question: '这段实习里，哪一项由你亲自负责的产品交付最值得放在前面？',
    hint: '可以是亲手写或改过的需求说明、原型、验收规则，也可以是参与推动的实际决策。',
  },
  project: {
    label: '项目经历',
    objective: '核对用户与需求依据、本人做的取舍和交付、验证阶段和结果；AI 项目补充真实质量标准或失败处理。',
    question: '回到这个项目，哪一次由你参与的产品取舍最值得展开？',
    hint: '可以回想用户反馈后改掉的一处方案、第一版暂缓的一项功能，或验收时调过的一条规则。',
  },
  strengths: {
    label: '个人优势',
    objective: '从已确认经历提炼 2–3 条对所选方向有区分度的能力，每条都有简短实例，避免复述项目或堆工具名。',
    question: '前面的经历里，你最想让招聘方记住哪项已经用实际交付证明的产品能力？',
    hint: '可以指向一次需求判断、一次原型和交付，或者一次验证后的迭代。选你最能讲清楚的一项。',
  },
  skills: {
    label: '技能',
    objective: '按所选方向整理真正实践过的方法、工具和技能。用有证据的能力替换工具堆叠，避免和项目正文重复。',
    question: '这些技能里，你最有把握用实际应用举例的是哪一项？',
    hint: '想想你用哪种方法完成过真实需求、设计过流程或验证过一个方案。',
  },
  other: {
    label: '补充经历',
    objective: '核对这段内容对所选方向的具体价值。保留有依据的贡献或成果，精简空泛、重复表述。',
    question: '这段内容里，哪项实际工作或结果最能帮助招聘方理解你的能力？',
    hint: '可以指出原文的一处真实成果，再说明它发生在哪个场景。',
  },
} satisfies Record<ProductReviewStage, { label: string; objective: string; question: string; hint: string }>

export const usesProductReferences = (stage?: ProductReviewStage) => stage === 'position' || stage === 'strengths' || stage === 'skills'

export function careerReviewStage(target: CareerTarget, heading: string): ProductReviewStage {
  if (target.section === 'education') return 'education'
  if (target.section === 'experience') return 'experience'
  if (target.section === 'projects') return 'project'
  if (target.section === 'skills') return 'skills'
  if (target.section === 'selfEvaluation') return 'strengths'
  if (target.section === 'custom' && /^(?:教育背景|教育经历|教育信息)$/u.test(heading.trim())) return 'education'
  if (target.section === 'custom' && /^(?:实习|工作|职业)(?:经验|经历|实践)$/u.test(heading.trim())) return 'experience'
  if (target.section === 'custom' && /^(?:项目经验|项目经历|项目实践)$/u.test(heading.trim())) return 'project'
  if (target.section === 'custom' && /^(?:专业技能|技能特长|技能清单)$/u.test(heading.trim())) return 'skills'
  if (target.section === 'custom' && /求职定位|求职意向|职业定位|求职目标/u.test(heading)) return 'position'
  if (target.section === 'custom' && /个人优势|自我评价|岗位匹配能力/u.test(heading)) return 'strengths'
  return 'other'
}

export function resumeReviewStages(task: Pick<CareerTask, 'targets' | 'document'>) {
  const targets = new Map(task.targets.map(target => [target.blockId, target]))
  const stages = new Map<string, ProductReviewStage>()
  for (const section of task.document.sections) for (const block of section.blocks) {
    const target = targets.get(block.blockId)
    if (target) stages.set(target.blockId, careerReviewStage(target, section.title))
  }
  return stages
}

export function isExperienceStage(stage?: ProductReviewStage) {
  return stage === 'experience' || stage === 'project'
}

// Only used to recover questions written by the old skill-section planner.
export function asksForSkillChecklist(text: string) {
  if ((text.match(/、/gu)?.length ?? 0) >= 3) return true
  return /哪些(?:是|属于|用|由|有|实际|技能|工具|技术|方法|部分|环节|场景|能力)|(?:其中|分别|具体|验证过|使用过|用过|做过|实现过|配置过)(?:了)?哪些|哪几(?:项|个|种)|逐(?:一|项|个)(?:说明|确认|介绍|列出|回答)|分别(?:是|说|用|介绍|说明|实现|负责|对应|做|确认)|各自(?:是|如何|怎么|用)/u.test(text)
}

export function sectionReviewAgenda(task: CareerTask, product: boolean, available: { blockId: string; title: string | null; subtitle: string | null; dateRange: string | null; body: string }[]) {
  const targets = new Map(task.targets.map(target => [target.blockId, target]))
  const blocks = new Map(available.map(block => [block.blockId, block]))
  const gaps: CareerFactGap[] = []
  for (const section of task.document.sections) {
    for (const entry of section.blocks) {
      const target = targets.get(entry.blockId)
      const block = blocks.get(entry.blockId)
      const stage = target && careerReviewStage(target, section.title)
      if (!stage || !block) continue
      const fields = [block.title, block.subtitle, block.dateRange, block.body].filter(value => !!value?.trim()) as string[]
      if (!fields.length) continue
      const step = productStages[stage]
      const heading = section.title || step.label
      const label = heading + (block.title && block.title !== heading ? ' · ' + block.title : '')
      const generalReview: NonNullable<CareerFactGap['generalReview']> = { label, ...(product && { productStage: stage }) }
      if (stage === 'education') {
        generalReview.keepReason = '已按原件核对教育信息：' + fields.join('，').slice(0, 160)
        generalReview.evidence = [{ blockId: block.blockId, quote: fields[0] }]
      } else if (product) {
        generalReview.question = step.question
        generalReview.hint = step.hint
      } else {
        generalReview.needsReview = true
      }
      gaps.push({ id: 'direction-review-' + block.blockId, source: 'factGaps', category: 'OTHER', description: product || stage === 'education' ? step.objective : label, relatedBlockId: block.blockId, generalReview })
    }
  }
  return gaps
}

export function productReviewPolicy(stage: ProductReviewStage) {
  return {
    stage: productStages[stage].label,
    rewritePolicy: '覆盖当前区块有依据的产品链路，优先体现问题来源、个人判断、留下的交付物、实际验证与反馈迭代。精简重复或低相关文字，但保留能说明价值的具体成果和已核实数据。按已确认事实写正式简历语言。',
  }
}
