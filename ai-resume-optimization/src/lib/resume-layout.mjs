export const resumeBodySize = value => value.replace(/\s/gu, '').length

export function resumeBodyLimits(layout, blocks) {
  const extra = Math.floor(layout.extraChars / Math.max(1, blocks.length))
  return Object.fromEntries(blocks.map(block => [block.blockId, resumeBodySize(block.body) + extra]))
}

export function resumeLayoutIssue(original, candidate, limit) {
  if (limit !== undefined && resumeBodySize(candidate) > limit) return `当前版式限制本段最多 ${limit} 个非空白字符。请精炼本段，保留真实成果和职责。`
  const headings = original.split(/\r?\n/u).map(line => line.trim()).filter(line => /^(?:\*\*[^*]+\*\*$|#{1,6}\s+\S)/u.test(line))
  const candidateLines = candidate.split(/\r?\n/u).map(line => line.trim())
  let lastIndex = -1
  for (const heading of headings) {
    lastIndex = candidateLines.indexOf(heading, lastIndex + 1)
    if (lastIndex === -1) return '请按原顺序保留独立加粗小标题和项目名。'
  }
}
