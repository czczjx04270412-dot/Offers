interface NumberEvidence {
  activeBlockText?: string
  userQuotes: readonly string[]
  /** Full, verified applicant replies for these citations, including any caveats around a quoted phrase. */
  definitionAnswers?: readonly string[]
}

type NumberCheck =
  | { kind: 'supported'; blockQuote?: string }
  | { kind: 'unknown'; tokens: string[] }
  | { kind: 'clarify'; question: string }

type CountUnit = 'consultations' | 'people' | 'uniquePeople' | 'personVisits' | 'projects' | 'views'
interface Quantity {
  value: string
  lowerBound: boolean
  unit?: CountUnit
  adjacent: string
  clause: string
  start: number
  stage?: 'before' | 'after'
}

// Hyphens between digits separate dates/ranges. A standalone sign belongs to the number.
const numberPattern = /(?:(?<![\d%])[+-])?(?:\d+(?:[.,]\d+)*|\.\d+)(?:[eE][+-]?\d+)?(?:\s*%)?/g

function normalizeNumber(token: string): string {
  const percent = token.endsWith('%')
  const number = (percent ? token.slice(0, -1) : token).trim()
  const [rawMantissa, exponent] = number.replace(/^[+-]/, '').toLowerCase().split('e')
  let mantissa = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(rawMantissa) ? rawMantissa.replace(/,/g, '') : rawMantissa
  if (/^\d*(?:\.\d+)?$/.test(mantissa)) {
    const [integer, decimal = ''] = mantissa.split('.')
    const fraction = decimal.replace(/0+$/, '')
    mantissa = (integer.replace(/^0+/, '') || '0') + (fraction ? '.' + fraction : '')
  }
  // Keep arbitrary precision and retain percent as a distinct numeric unit.
  const scientific = exponent === undefined ? '' : 'e' + (exponent.startsWith('-') ? '-' : '') + (exponent.replace(/^[+-]/, '').replace(/^0+/, '') || '0')
  return (number.startsWith('-') && mantissa !== '0' ? '-' : '') + mantissa + scientific + (percent ? '%' : '')
}

const labels: [CountUnit, string][] = [
  ['views', '播放(?:量|次数|数)|views?\\b'],
  ['personVisits', '人次'],
  ['uniquePeople', '(?:独立|不同|不重复|唯一|去重(?:后)?(?:的)?)(?:咨询)?(?:用户|客户|人数|人)|unique\\s+users?\\b'],
  ['people', '咨询(?:用户|者|人数)'],
  ['consultations', '(?:(?:有效|相关|线上|线下|用户|客户)\\s*)*(?:咨询|问询)(?:记录|次数|条数|量|数)?|(?:user\\s+)?(?:consultations?|inquiries)\\b'],
  ['people', '(?:试用|注册|活跃|接受咨询的)?(?:用户|客户|受访者|参与者|人数|人)(?!次)|users?\\b'],
  ['projects', '项目|projects?\\b'],
]

const units = labels.map(([unit, label]) => ({
  unit,
  after: new RegExp('^(?:[个位名条次笔份项]\\s*)?(?:' + label + ')', 'i'),
  before: new RegExp('(?:' + label + ')(?:总数|数量|总计|合计|累计|共计|人数|数)?(?:约?为|约有|共|已?达(?:到)?|有|是|约|[:：])?$', 'i'),
}))

function quantities(text: string): Quantity[] {
  const result: Quantity[] = []
  // Preserve the original clause and position for an exact, auditable resume quote.
  const clauses = /(?:[^。！？!?；;\r\n，,]|(?<=[\d０-９])[,，](?=[\d０-９]))+/g
  for (const part of text.matchAll(clauses)) {
    const clause = part[0]
    // Spell out the calendar units implicit in ISO dates and four-digit year ranges.
    const digits = '零一二三四五六七八九'
    const normalized = clause.normalize('NFKC')
      .replace(/([一二两三四五六七八九])(?=万(?:[余多]|[\s到至播放人次，。；]|$))/gu, value => value === '两' ? '2' : String(digits.indexOf(value)))
      .replace(/(?<!\d)(\d{4})[-/](0?[1-9]|1[0-2])[-/](0?[1-9]|[12]\d|3[01])(?!\d)/g, '$1年$2月$3日')
      .replace(/(?<!\d)(\d{4})\s*[-–—至到]\s*(\d{4})(?!\d)\s*年?/g, '$1年至$2年')
    for (const match of normalized.matchAll(numberPattern)) {
      const raw = match[0]
      const index = match.index!
      const left = normalized.slice(Math.max(0, index - 80), index).trimEnd()
      const tail = normalized.slice(index + raw.length, index + raw.length + 80).trimStart()
      const scale = !raw.includes('%') && tail.match(/^(?:万|[wW](?![a-zA-Z]))/u)?.[0]
      const right = scale ? tail.slice(scale.length).trimStart() : tail
      const prefix = left.match(/(?:超过|超出|超|逾|至少|不少于|over\s*|more than\s*)$/i)?.[0] || ''
      const suffix = right.match(/^(?:\+|余|多|以上)/)?.[0] || ''
      // “500 次以上的咨询” places the same lower-bound marker after its classifier.
      const after = right.slice(suffix.length).trimStart().replace(/^([个位名条次笔份项人])\s*以上(?:的)?\s*/, '$1')
      const before = left.slice(0, left.length - prefix.length).trimEnd()
      // A noun before the number can supply the unit in “咨询量达到 500 条”.
      const named = units.find(label => label.after.test(after))?.unit
      // “500 名用户咨询了客服” counts people, whereas “500 条用户咨询” counts inquiries.
      const afterUnit = /^[名位]/.test(after) && named === 'consultations' ? 'people' : named
      const beforeUnit = /^(?:[个位名条次笔份项人](?:以上|左右)?\s*)?(?:$|[.）)])/u.test(after)
        ? units.find(label => label.before.test(before))?.unit : undefined
      // Isolate calendar units from connective prose such as “10 月至” or “11 月中旬”.
      // Keep any other unknown unit attached to its noun, e.g. “轮问答”.
      const suffixUnit = after.match(/^(?:个?月|年|日|[\p{L}]+)/u)?.[0]
      const adjacent = suffixUnit ? 'after:' + suffixUnit : 'before:' + (before.match(/[\p{L}]+$/u)?.[0] || '')
      let unit = afterUnit === 'people' && beforeUnit === 'uniquePeople' ? beforeUnit : afterUnit || beforeUnit
      if (!unit && scale && /播放量|播放次数/u.test(normalized)) unit = 'views'
      if (unit === 'people' && (/(?:去重后|不重复|独立)的?$/.test(before) || /^(?:[个位名]\s*)?(?:用户|客户|人)\s*[(（]去重/.test(after))) unit = 'uniquePeople'
      const beforeStage = /(?:改版|优化|上线|调整|修改|更改|变更|迭代|实施|更新)前[^\d]{0,12}$|(?:从|由)\s*$/u.test(left)
      const afterStage = /(?:改版|优化|上线|调整|修改|更改|变更|迭代|实施|更新)后[^\d]{0,12}$/u.test(left)
        || /(?:从|由)[^。！？]*\d[^。！？]*(?:到|至)\s*$/u.test(left)
      const stage = beforeStage ? 'before' : afterStage ? 'after' : undefined
      const number = normalizeNumber(raw)
      const scaled = scale && /^-?\d+(?:\.\d+)?$/u.test(number) && number.length < 25
        ? normalizeNumber(number.replace(/\.(\d{1,4})$/u, (_, fraction) => fraction.padEnd(4, '0')) + (number.includes('.') ? '' : '0000'))
        : number
      result.push({ value: scaled, lowerBound: Boolean(prefix || suffix || /^[个位名条次笔份项人]\s*以上/.test(right)), unit,
        adjacent: scale ? 'scaled' : adjacent, clause, start: part.index!, stage })
    }
  }
  return result
}

function sameUnit(claim: Quantity, source: Quantity): boolean {
  if (claim.unit || source.unit) return claim.unit === source.unit || (claim.unit === 'people' && source.unit === 'uniquePeople')
  return claim.adjacent === source.adjacent
}

function definedUnit(quote: string): CountUnit | undefined {
  // An explicit definition can resolve the one count in the block. A mention
  // of deduplication alone says nothing about which entity was counted.
  const normalized = quote.normalize('NFKC').trim().replace(/[。.!]$/, '').trim()
  const definition = normalized.match(/^(?:(?:这里的数字|这个数字|这个数|统计口径|统计单位|统计的|这里)(?:指的是|指|是|为)|是)\s*(.+)$/)
    || normalized.match(/^按\s*(.+?)(?:统计|计数|计算)$/)
  if (!definition) return
  const noun = definition[1].trim()
  return labels.find(([, label]) => new RegExp('^(?:' + label + ')(?:总数|人数|数量|数)?$', 'i').test(noun))?.[0]
}

export function checkCareerNumbers(generated: string, { activeBlockText = '', userQuotes, definitionAnswers = [] }: NumberEvidence): NumberCheck {
  const claims = quantities(generated)
  if (!claims.length) return { kind: 'supported' }
  const quotes = userQuotes.flatMap(quantities)
  const block = quantities(activeBlockText)
  const available = new Set([...quotes, ...block].map(source => source.value))
  const unknown = [...new Set(claims.map(claim => claim.value).filter(value => !available.has(value)))]
  if (unknown.length) return { kind: 'unknown', tokens: unknown }

  const definitions = new Set(definitionAnswers.filter(answer => userQuotes.some(quote => answer.includes(quote)))
    .map(definedUnit).filter(unit => unit !== undefined))
  const countValues = new Set(block.map(source => source.value))
  const evidence: Quantity[] = []
  for (const claim of claims) {
    const sameAmount = (source: Quantity) => source.value === claim.value && source.lowerBound === claim.lowerBound && (!claim.stage || !source.stage || claim.stage === source.stage)
    const qualifiedViews = (source: Quantity) => ((source.unit === 'views' && claim.adjacent === 'scaled') ||
      (claim.unit === 'views' && source.adjacent === 'scaled')) && definitionAnswers.some(answer => /播放量|播放次数/u.test(answer))
    if (quotes.some(source => sameAmount(source) && (sameUnit(claim, source) || qualifiedViews(source)))) continue
    const inBlock = block.find(source => sameAmount(source) && (sameUnit(claim, source) ||
      (countValues.size === 1 && definitions.size === 1 && claim.unit !== undefined && definitions.has(claim.unit))))
    if (inBlock) {
      evidence.push(inBlock)
      continue
    }
    const source = [...quotes, ...block].find(item => item.value === claim.value)!
    const excerpt = source.clause.trim()
    const wording = excerpt.length <= 100 ? '「' + excerpt + '」里的数字' : '原文中的 ' + source.value
    let question = '具体按什么口径统计？'
    if (claim.stage && source.stage && claim.stage !== source.stage) {
      return { kind: 'unknown', tokens: [claim.value] }
    }
    if ((claim.unit === 'people' || claim.unit === 'uniquePeople') && source.unit === 'consultations' ||
      claim.unit === 'consultations' && (source.unit === 'people' || source.unit === 'uniquePeople')) {
      question = '统计的是咨询条数，还是去重后的用户人数？'
    } else if (claim.unit === 'uniquePeople' && source.unit === 'people') {
      question = '是去重后的用户人数吗？'
    } else if (claim.lowerBound !== source.lowerBound) {
      question = '表示一个下限，还是准确的数量？'
    }
    return { kind: 'clarify', question: wording + question }
  }
  if (!evidence.length) return { kind: 'supported' }
  const start = Math.min(...evidence.map(source => source.start))
  const end = Math.max(...evidence.map(source => source.start + source.clause.length))
  return { kind: 'supported', blockQuote: activeBlockText.slice(start, end).trim() }
}
