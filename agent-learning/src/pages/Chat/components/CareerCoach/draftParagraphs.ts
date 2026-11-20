import { diffArrays } from 'diff'
import type { CareerTask } from '@learning/api/career'

// targets[].text is the upload snapshot. Later interviews can edit the same item again.
export function currentDraftBody(task: CareerTask, blockId: string): string | undefined {
  const target = task.targets.find(item => item.blockId === blockId)
  if (!target) return undefined
  const resume = task.currentResume
  if (target.section === 'skills') return resume.skillContent ?? ''
  if (target.section === 'selfEvaluation') return resume.selfEvaluationContent ?? ''
  const items = target.section === 'custom' ? resume.customData?.[target.customSectionId!] : resume[target.section]
  const item = Array.isArray(items) && items.find(item => item.id === target.itemId)
  if (!item) return undefined
  return item[target.section === 'experience' ? 'details' : 'description'] ?? ''
}

const listMarker = /^\s*(?:[-*+]\s+|[•●▪]\s*|\d{1,3}[.)]\s+|\d{1,3}[、）]\s*)/
const unwrapEmphasis = (line: string) => line
  .replace(/(\*{1,3})(?=\S)(.+?)\1/g, '$2')
  .replace(/(?<![a-zA-Z0-9_])(_{1,3})(?=\S)(.+?)\1(?![a-zA-Z0-9_])/g, '$2')

function paragraphs(body: string) {
  let end = 0
  const rows = []
  for (const match of body.matchAll(/[^\r\n]+/g)) {
    const raw = match[0]
    const prefix = raw.match(listMarker)?.[0] ?? ''
    const text = unwrapEmphasis(raw.slice(prefix.length)).replace(listMarker, '').trim()
    if (!text) continue
    const key = text.replace(/\s+/g, ' ').replace(/(?<=[\p{Script=Han}，。：；、]) | (?=[\p{Script=Han}，。：；、])/gu, '')
    rows.push({ raw, prefix, text, key, gap: body.slice(end, match.index) })
    end = match.index + raw.length
  }
  return { rows, tail: body.slice(end) }
}

type Row = ReturnType<typeof paragraphs>['rows'][number]
interface Edit { start: number; before: Row[]; after: Row[]; text: string }

export function reviewParagraphs(current: string, candidate: string) {
  const { rows, tail } = paragraphs(current)
  const next = paragraphs(candidate).rows
  const changes: Edit[] = []
  const diff = diffArrays(rows.map(row => row.key), next.map(row => row.key), { timeout: 200 })
  let oldIndex = 0, newIndex = 0
  let change: Edit | undefined
  for (const part of diff ?? [{ removed: true, count: rows.length }, { added: true, count: next.length }]) {
    if (!part.added && !part.removed) {
      oldIndex += part.count
      newIndex += part.count
      change = undefined
      continue
    }
    if (!change) {
      change = { start: oldIndex, before: [], after: [], text: '' }
      changes.push(change)
    }
    if (part.removed) {
      change.before = rows.slice(oldIndex, oldIndex + part.count)
      oldIndex += part.count
    } else {
      change.after = next.slice(newIndex, newIndex + part.count)
      change.text = change.after.map(row => row.text).join('\n')
      newIndex += part.count
    }
  }
  const newline = (current.match(/\r\n|\r|\n/) ?? candidate.match(/\r\n|\r|\n/))?.[0] ?? '\n'
  return { changes, rows, tail, newline }
}

export function confirmedBody(review: ReturnType<typeof reviewParagraphs>, edits: Record<number, string>) {
  const { changes, rows, tail, newline } = review
  const result: Row[] = []
  let cursor = 0
  for (const [i, change] of changes.entries()) {
    result.push(...rows.slice(cursor, change.start))
    cursor = change.start + change.before.length
    const edited = edits[i] !== undefined && edits[i] !== change.text
    const replacement = edited ? paragraphs(edits[i]).rows : change.after
    for (const [j, row] of replacement.entries()) {
      const prior = change.before[j]
      const proposed = change.after[j]
      let raw = row.raw
      if (prior?.key === row.key) raw = prior.raw
      else if (edited && proposed?.text === row.text) raw = proposed.raw
      else if (edited && !row.prefix) raw = (proposed?.prefix || prior?.prefix || '') + raw
      const gap = prior?.gap || row.gap.replace(/\r\n|\r|\n/g, newline)
      result.push({ ...row, raw, gap })
    }
  }
  result.push(...rows.slice(cursor))
  return result.map((row, i) => (i === 0 ? rows[0]?.gap ?? '' : row.gap || newline) + row.raw).join('') + tail
}
