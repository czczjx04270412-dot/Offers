import { getProcessor, type BytemdPlugin } from 'bytemd'
import { markdownPlugins } from '@resume/utils/markdown'

type ChangeKind = 'modified' | 'added'
interface Position { start: { offset?: number }; end: { offset?: number } }
interface MarkdownNode { type: string; depth?: number; children?: MarkdownNode[]; position?: Position }
interface HtmlNode { type: string; tagName?: string; children?: HtmlNode[]; position?: Position; properties?: Record<string, unknown> }
interface Block { key: string; text: string; terms: Set<string> }
export type ComparisonMarks = Map<string, ChangeKind>

const parser = getProcessor({ plugins: markdownPlugins })
const blockTags: Record<string, string> = { paragraph: 'p', listItem: 'li', tableRow: 'tr', code: 'pre', thematicBreak: 'hr' }

function blocks(content: string): Block[] {
  const result: Block[] = []
  const walk = (node: MarkdownNode) => {
    const tag = blockTags[node.type]
      || (node.type === 'heading' ? `h${node.depth}` : '')
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (tag && start !== undefined && end !== undefined) {
      const text = content.slice(start, end).trim()
      const plain = Array.from(text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''))
      const terms = new Set(plain.length < 2 ? plain : plain.slice(1).map((char, index) => plain[index]! + char))
      result.push({ key: `${tag}:${start}`, text, terms })
      return
    }
    node.children?.forEach(walk)
  }
  walk(parser.parse(content) as unknown as MarkdownNode)
  return result
}

function similarity(left: Block, right: Block): number {
  if (!left.terms.size || !right.terms.size) return 0
  let shared = 0
  for (const term of left.terms) if (right.terms.has(term)) shared++
  return 2 * shared / (left.terms.size + right.terms.size)
}

export function resumeComparisonMarks(before: string, after: string) {
  const left = blocks(before)
  const right = blocks(after)
  const beforeMarks: ComparisonMarks = new Map()
  const afterMarks: ComparisonMarks = new Map()
  let start = 0
  while (start < left.length && start < right.length && left[start]!.text === right[start]!.text) start++
  let leftEnd = left.length
  let rightEnd = right.length
  while (leftEnd > start && rightEnd > start && left[leftEnd - 1]!.text === right[rightEnd - 1]!.text) { leftEnd--; rightEnd-- }
  const previous = left.slice(start, leftEnd)
  const next = right.slice(start, rightEnd)
  const pair = (a: Block, b: Block) => {
    if (a.text !== b.text) { beforeMarks.set(a.key, 'modified'); afterMarks.set(b.key, 'modified') }
  }
  // 大段内容全部重写时限制矩阵大小，避免比较界面占用过多内存。
  if (previous.length * next.length > 250_000) {
    const count = Math.min(previous.length, next.length)
    for (let index = 0; index < count; index++) pair(previous[index]!, next[index]!)
    previous.slice(count).forEach(block => beforeMarks.set(block.key, 'modified'))
    next.slice(count).forEach(block => afterMarks.set(block.key, 'added'))
    return { before: beforeMarks, after: afterMarks }
  }
  const width = next.length + 1
  const scores = new Float32Array((previous.length + 1) * width)
  const directions = new Uint8Array(scores.length)
  for (let i = 1; i <= previous.length; i++) { scores[i * width] = i; directions[i * width] = 1 }
  for (let j = 1; j <= next.length; j++) { scores[j] = j; directions[j] = 2 }
  for (let i = 1; i <= previous.length; i++) {
    for (let j = 1; j <= next.length; j++) {
      const a = previous[i - 1]!
      const b = next[j - 1]!
      const replacement = scores[(i - 1) * width + j - 1]! + (a.text === b.text ? 0 : 1.5 - similarity(a, b))
      const removed = scores[(i - 1) * width + j]! + 1
      const added = scores[i * width + j - 1]! + 1
      const index = i * width + j
      if (replacement <= removed && replacement <= added) scores[index] = replacement
      else if (removed <= added) { scores[index] = removed; directions[index] = 1 }
      else { scores[index] = added; directions[index] = 2 }
    }
  }
  let i = previous.length
  let j = next.length
  while (i > 0 || j > 0) {
    const direction = directions[i * width + j]
    if (direction === 1) beforeMarks.set(previous[--i]!.key, 'modified')
    else if (direction === 2) afterMarks.set(next[--j]!.key, 'added')
    else pair(previous[--i]!, next[--j]!)
  }
  return { before: beforeMarks, after: afterMarks }
}

export function comparisonHighlightPlugin(marks: ComparisonMarks): BytemdPlugin {
  return { rehype: processor => processor.use(() => (tree: unknown) => {
    const walk = (node: HtmlNode) => {
      const kind = marks.get(`${node.tagName}:${node.position?.start.offset}`)
      if (node.type === 'element' && kind) {
        node.properties ??= {}
        node.properties['data-resume-diff'] = kind
        node.properties.title = kind === 'modified' ? '原文修改' : '新增段落'
      }
      node.children?.forEach(walk)
    }
    walk(tree as HtmlNode)
  }) }
}
