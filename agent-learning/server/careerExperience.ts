// Keep the complete interview quotation as evidence. A model may quote just the
// object of a denial, so its selected substring cannot establish polarity.
function clauses(value: string) {
  return value.normalize('NFKC').split(/[。；;！？!?，,\n]+|\.(?=\s|$)|但是|(?<!不)但(?!凡)|不过|而是|(?:并且|而且|也|并|且|却)(?=\s*(?:没|未|不熟悉|不会))|\bbut\b/iu)
    .map(part => part.trim().replace(/^[*•·\s-]+|[*\s]+$/gu, '').replace(/^[^:]{1,24}:\s*/u, '')).filter(Boolean)
}

const preamble = /^(?:(?:本人|我(?:们)?|自己|候选人|(?:在)?(?:这个|该|本)项目(?:中|里)?|项目中?|方案中?|其实|实际上?|这次|当时|此前|之前|目前|完全|确实|暂时|也|还|尚|并|从来)\s*)+/u
const absence = /^(?:没有|没|尚未|从未|未曾?|不曾)\s*(?:(?:具体|实际|独立|亲自|完整|真正|正式|直接|系统)(?:地|的)?\s*)*(?:使用|用到|采用|接入|用|做|参与|实施|实现|搭建|负责|主导|接触|开发|编写|撰写|写|设计|操作|开展|组织|进行|落地|搭|部署|上线|参考|借鉴|借用|学)(?:过|了)?\s*(.*)$/iu
const noExperience = /^(?:没有|没|缺乏|缺少|尚无|暂无|无)(.{0,40}?)(?:经历|经验)$/u
const unfamiliar = /^(?:不(?:太)?熟悉|不(?:太)?了解|不掌握|不会(?:使用|用|做|写|开发|操作|搭建)|不会(?=\s*[a-z]))\s*(.*)$/iu
const englishDenial = /^(?:i\s+|we\s+)?(?:(?:have\s+not|haven['’]t|did\s+not|didn['’]t|never)\s+(?:personally\s+)?(?:implement(?:ed)?|use[d]?|build|built|do(?:ne)?|participat(?:e|ed)\s+in|work(?:ed)?\s+(?:on|with))|(?:have\s+)?no\s+experience(?:\s+(?:with|in))?)\b\s*(.*)$/iu

// Returns the named activity, or an empty string for a denial without an object.
// Project outcomes such as “不再串项目” and “未再发生故障” are not experience denials.
function deniedActivity(clause: string): string | undefined {
  const phrase = clause.replace(preamble, '').trim()
  if (/^(?:不会|不太会)$/u.test(phrase)) return ''
  // In “不熟悉流程的用户容易误操作”, the subject is the user of the product.
  if (/的(?:用户|客户|学生|访客|旧系统)(?:会|常|易|容易|往往|难以|无法|需要)/u.test(phrase)) return undefined
  const direct = absence.exec(phrase) || noExperience.exec(phrase) || unfamiliar.exec(phrase) || englishDenial.exec(phrase)
  if (direct) return direct[1]
  const topicFirst = /^(.{1,32}?)\s*(?:我(?:个人)?)?(?:并|还|暂时)?(?:没有|没|未)(?:做|用|接触|参与|负责)(?:过)?$/u.exec(phrase)
  return topicFirst?.[1]
}

export function onlyExperienceDenials(answer: string) {
  const parts = clauses(answer)
    .filter(part => !/^(?:嗯|是的|这个|这块|关于这点|这个项目里|在这个项目中)$/u.test(part))
  return parts.length > 0 && parts.every(part => deniedActivity(part) !== undefined || /^(?:我)?(?:暂时|还)?没有$/u.test(part))
}

export function hasExperienceDenial(answer: string) {
  return clauses(answer).some(part => deniedActivity(part) !== undefined)
}

function normalized(clause: string) {
  return clause.toLowerCase().replace(/^(?:本人|我(?:们)?|i\s+|we\s+)/iu, '')
    .replace(/^(?:实际(?:上)?|确实|只是|只)*(?:借用|借鉴|参考)/u, '参考').replace(/[\s了]/gu, '')
}

function topicNames(activity: string) {
  // Only the object of the denied action, never every tool in the sentence.
  const object = activity.trim().replace(/^(?:(?:完整|真正|任何|独立|实际|正式|系统性|相关|相应)(?:的)?\s*|(?:a|an|the|full|complete)\s+)*/iu, '')
    .split(/(?:用于|用来|进行|来做|\s+做|\s+for\s+)/iu)[0]
  const names = object.split(/及|以及|和|与|、|\band\b/iu).map(item => {
    const term = item.trim()
    return term.match(/^[a-z][a-z0-9+#./-]*/iu)?.[0] || term
  }).map(normalized).filter(name => name.length > 1 && !/^(?:这个|这项|相关|类似|这部分|这块)|^(?:项目|工作)$/u.test(name))
  if (names.includes('rag')) names.push('检索增强生成')
  else if (names.includes('检索增强生成')) names.push('rag')
  return names
}

export function careerExperienceIssue(text: string, currentBlock: string | undefined, topicAnswers: readonly string[]): string | undefined {
  const source = topicAnswers.map(clauses)
  const denied = new Map<string, number>()
  const affirmative = new Map<string, number>()
  source.forEach((parts, index) => {
    for (const part of parts) {
      const activity = deniedActivity(part)
      if (activity === undefined) affirmative.set(normalized(part), index)
      else for (const name of topicNames(activity)) denied.set(name, index)
    }
  })
  const baseline = new Set(clauses(currentBlock || '').map(normalized))
  for (const part of clauses(text)) {
    const claim = normalized(part)
    if (baseline.has(claim) && /^(?:针对|为了解决|解决|原有|旧系统|旧版|用户反馈|此前系统)|(?:导致|造成|时容易|时会)/u.test(part)) continue
    if (deniedActivity(part) !== undefined) return '请从简历和新增事实中去掉未做、未用或缺少经验的表述。仅采用回答中能核实的行动、产物和结果。'
    for (const [name, latestDenial] of denied) {
      if (!claim.includes(name)) continue
      if (/^[a-z]/u.test(name)) {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        if (!new RegExp('(?<![a-z0-9])' + escaped + '(?![a-z0-9])', 'iu').test(part)) continue
      }
      // Retain the candidate's actual narrower contribution in their own words.
      // A fresh correction supersedes earlier claims about the same activity.
      if ((affirmative.get(claim) ?? -1) >= latestDenial) continue
      if (baseline.has(claim) && /^(?:参考|借鉴|借用)/u.test(part)) continue
      return '回答明确限定了这项工作。省略未经证实的实现、参与或技术标签；若确有较小范围的贡献，请采用候选人亲自说明的原话。'
    }
  }
}
