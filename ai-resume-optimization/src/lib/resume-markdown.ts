import { getProcessor } from 'bytemd'

const markdown = getProcessor({})
const emphasis = /(?<![\\*])(\*{1,3})((?:\\[^\r\n]|[^\\*\r\n]|\*(?!\*))+?)\1(?!\*)/gu
const protectedTypes = new Set(['code', 'inlineCode', 'html', 'definition', 'link', 'image'])
const opensWithPunctuation = /^[\p{P}$+<=>^`~|]/u
const endsWithPunctuation = /[\p{P}$+<=>^`~|]$/u

function protectedRanges(value: string) {
  const ranges: { start: number; end: number }[] = []
  const visit = (node: import('unist').Node) => {
    if (protectedTypes.has(node.type)) {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start !== undefined && end !== undefined) ranges.push({ start, end })
    } else if ('children' in node) {
      for (const child of (node as import('unist').Parent).children) visit(child)
    }
  }
  visit(markdown.parse(value))
  return ranges
}

/** Keep Word's inline emphasis readable where a punctuation boundary would print the delimiters. */
export function normalizeResumeMarkdown(value: string): string {
  let ranges: ReturnType<typeof protectedRanges> | undefined
  return value.replace(emphasis, (token, marker: string, content: string, offset: number) => {
    const text = content.trim()
    if (!text || marker === '*' && text !== content) return token
    const leading = content.match(/^\s*/u)![0]
    const trailing = content.match(/\s*$/u)![0]
    const adjacentBefore = offset > 0 && /[\p{L}\p{N}]$/u.test(value.slice(0, offset))
    const adjacentAfter = /^[\p{L}\p{N}]/u.test(value.slice(offset + token.length))
    const before = !leading && adjacentBefore && opensWithPunctuation.test(text) ? ' ' : leading
    const after = !trailing && adjacentAfter && endsWithPunctuation.test(text) ? ' ' : trailing
    const adjusted = before + marker + text + marker + after
    if (adjusted === token) return token
    ranges ??= protectedRanges(value)
    return ranges.some(range => range.start <= offset && offset < range.end) ? token : adjusted
  })
}

/** Word stores formatting and visible asterisks separately. Keep literal asterisks escaped in Markdown. */
export function escapeWordAsterisks(text: string): string {
  return text.replace(/(\\*)\*/gu, (_match, backslashes: string) => backslashes + backslashes + '\\*')
}
