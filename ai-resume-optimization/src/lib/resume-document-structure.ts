import type { CustomItem } from '@resume/types/resume'
import { escapeWordAsterisks, normalizeResumeMarkdown } from './resume-markdown'

interface PdfTextItem {
  str: string
  transform: number[]
  width: number
  height: number
  fontName: string
}

interface PdfRow {
  y: number
  items: PdfTextItem[]
}

function markdownTable(rows: string[][]): string {
  const escaped = rows.map(row => row.map(cell => cell.replace(/\|/g, '\\|').replace(/\n+/g, '<br>')))
  return [escaped[0], escaped[0].map(() => '---'), ...escaped.slice(1)]
    .map(row => '| ' + row.join(' | ') + ' |').join('\n')
}

/** PDF content streams may store a table column by column. Rebuild visual rows first. */
export function parsePdfPage(items: PdfTextItem[]) {
  const sorted = items.filter(item => item.str.trim()).sort((a, b) => b.transform[5] - a.transform[5] || a.transform[4] - b.transform[4])
  const rows: PdfRow[] = []
  for (const item of sorted) {
    const previous = rows.at(-1)
    if (previous && Math.abs(previous.y - item.transform[5]) <= Math.max(2, item.height * 0.25)) previous.items.push(item)
    else rows.push({ y: item.transform[5], items: [item] })
  }
  const cells = rows.map(row => {
    const result: { text: string; x: number; end: number }[] = []
    for (const item of row.items.sort((a, b) => a.transform[4] - b.transform[4])) {
      const previous = result.at(-1)
      if (previous && item.transform[4] - previous.end <= Math.max(12, item.height * 1.5)) {
        previous.text += ' ' + item.str
        previous.end = item.transform[4] + item.width
      } else result.push({ text: item.str, x: item.transform[4], end: item.transform[4] + item.width })
    }
    return result
  })
  const sizes = sorted.flatMap(item => Array.from({ length: Math.min(item.str.length, 100) }, () => item.height)).sort((a, b) => a - b)
  const bodySize = sizes[Math.floor(sizes.length / 2)] || 10
  const left = Math.min(...sorted.map(item => item.transform[4]))
  const right = Math.max(...sorted.map(item => item.transform[4] + item.width))
  const isHeading = (row: PdfRow) => {
    const text = row.items.map(item => item.str).join(' ').trim()
    return text.length <= 24 && /^[\u4e00-\u9fffA-Za-z ]+$/.test(text)
      && row.items[0].transform[4] <= left + 5 && row.items.every(item => item.height >= bodySize * 1.2)
  }
  const headings = rows.filter(isHeading)
  const headingFonts = new Set(headings.flatMap(row => row.items.map(item => item.fontName)))
  const firstSection = headings.find(row => row.items[0].height < bodySize * 1.6) ?? headings[0]
  const nameSize = firstSection && Math.max(0, ...rows.slice(0, rows.indexOf(firstSection))
    .filter(row => /^[\u4e00-\u9fffA-Za-z ]{2,25}$/u.test(row.items.map(item => item.str).join(' ').trim()))
    .map(row => row.items[0].height))
  const sectionSizes = headings.filter(row => !firstSection || row.y <= firstSection.y).map(row => row.items[0].height).sort((a, b) => a - b)
  const headerSize = sectionSizes[Math.floor(sectionSizes.length / 2)]
  const datedEntry = /(?:19|20)\d{2}\s*[.\-/年]\s*\d{1,2}\s*(?:—|–|-|~|～|至|到)\s*(?:(?:19|20)\d{2}|至今|现在|Present)/iu
  const output: string[] = []
  for (let index = 0; index < rows.length; index++) {
    const first = cells[index]
    let end = index + 1
    if (first.length >= 3 && first.length <= 8) {
      while (end < rows.length && cells[end].length === first.length
        && cells[end].every((cell, column) => {
          const reference = first[column]
          return Math.abs((cell.x + cell.end) / 2 - (reference.x + reference.end) / 2) < 16
            || Math.abs(cell.x - reference.x) < 8
        }) && rows[end - 1].y - rows[end].y < bodySize * 3) end++
    }
    if (end - index >= 3) {
      output.push('\n' + markdownTable(cells.slice(index, end).map(row => row.map(cell => cell.text.trim()))) + '\n')
      index = end - 1
      continue
    }
    const row = rows[index]
    const text = row.items.map(item => item.str).join(' ').trim().replace(/^[•·●]\s*/, '- ')
    if (isHeading(row)) output.push('\n# ' + text + '\n')
    else if (text.length <= 125 && !/^[-•]|[。；]/.test(text)
      && row.items[0].transform[4] <= left + 8
      && (headingFonts.has(row.items[0].fontName) && datedEntry.test(text)
        || /[｜|]/u.test(text) && row.items.some(item => headingFonts.has(item.fontName))
        || row.items.every(item => headingFonts.has(item.fontName)) && text.length < 40)) {
      output.push('\n**' + text + '**\n')
    } else {
      const previous = rows[index - 1]
      const previousRight = previous && Math.max(...previous.items.map(item => item.transform[4] + item.width))
      const wrappedLine = previous && previousRight >= right - 24 && previous.y - row.y < bodySize * 1.9
        && !text.startsWith('- ') && !(datedEntry.test(text) && headingFonts.has(row.items[0].fontName)) && output.length > 0 && !output.at(-1)!.endsWith('\n')
        && row.items.every(item => Math.abs(item.height - bodySize) < 1)
      if (wrappedLine) {
        const last = output.length - 1
        const space = /[A-Za-z0-9]$/.test(output[last]) || /^[A-Za-z0-9]/.test(text) ? ' ' : ''
        output[last] += space + text
      } else output.push(text)
    }
  }
  return { text: output.join('\n'), bodySize, headerSize, nameSize }
}

function docxEmphasis(content: string, marker: string): string {
  const text = content.trim()
  return text ? content.replace(text, () => marker + text + marker) : content
}

/** Mammoth HTML retains tables, lists and emphasis that extractRawText discards. */
export function docxHtmlToMarkdown(html: string): string {
  const document = new DOMParser().parseFromString(html, 'text/html')
  const convert = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return escapeWordAsterisks(node.textContent || '')
    if (!(node instanceof Element)) return ''
    const content = Array.from(node.childNodes).map(convert).join('')
    switch (node.tagName) {
      case 'TABLE': {
        const rows = Array.from(node.querySelectorAll('tr')).map(row => Array.from(row.children)
          .filter(cell => cell.tagName === 'TD' || cell.tagName === 'TH')
          .flatMap(cell => {
            const value = Array.from(cell.childNodes).map(convert).join('').trim()
            return [value, ...Array(Math.max(0, Number(cell.getAttribute('colspan') || 1) - 1)).fill('')]
          }))
        const width = Math.max(0, ...rows.map(row => row.length))
        return rows.length ? '\n\n' + markdownTable(rows.map(row => [...row, ...Array(width - row.length).fill('')])) + '\n\n' : ''
      }
      case 'STRONG': case 'B': return docxEmphasis(content, '**')
      case 'EM': case 'I': return docxEmphasis(content, '*')
      case 'BR': return '\n'
      case 'LI': return '- ' + content.trim() + '\n'
      case 'UL': case 'OL': return '\n\n' + content.trim() + '\n\n'
      case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6':
        return '\n\n' + '#'.repeat(Number(node.tagName[1])) + ' ' + content.trim() + '\n\n'
      case 'P': return content.trim() + '\n\n'
      default: return content
    }
  }
  return normalizeResumeMarkdown(Array.from(document.body.childNodes).map(convert).join('').trim())
}

export function customSectionMarkdown(items: CustomItem[] = []): string {
  return items.filter(item => item.visible !== false).map(item => [
    item.title && '**' + item.title + '**', item.subtitle, item.dateRange, item.description,
  ].filter(Boolean).join('\n\n')).join('\n\n')
}
