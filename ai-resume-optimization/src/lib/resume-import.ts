import { DEFAULT_RESUME_DATA, type ResumeData, type Education, type Experience, type Project, type MenuSection } from '@resume/types/resume'
import { docxHtmlToMarkdown, parsePdfPage } from '@resume/lib/resume-document-structure'

export interface ParsedResume {
  text: string
  pages?: number
  prefill: Partial<ResumeData>
  needsReview: boolean
}

const MAX_FILE_BYTES = 10 * 1024 * 1024
const DATE_RANGE = /((?:19|20)\d{2}(?:[.\/年-]\d{1,2}月?)?)\s*(?:—|–|-|~|～|至|到)\s*((?:19|20)\d{2}(?:[.\/年-]\d{1,2}月?)?|至今|现在|Present)/i
const SECTION_NAMES: Record<string, string> = {
  教育背景: 'education', 教育经历: 'education', 学习经历: 'education',
  工作经历: 'experience', 工作经验: 'experience', 实习经历: 'experience', 实践经历: 'experience',
  项目经历: 'projects', 项目经验: 'projects',
  专业技能: 'skills', 个人技能: 'skills', 技能特长: 'skills', 技能清单: 'skills',
  自我评价: 'selfEvaluation', 个人总结: 'selfEvaluation', 个人简介: 'selfEvaluation', 个人优势: 'selfEvaluation',
  求职定位: 'custom', 岗位匹配能力: 'custom',
  基本信息: 'basic', 个人信息: 'basic', 联系方式: 'basic',
}
const HEADING = new RegExp('^(?:[一二三四五六七八九十0-9]+[、.．)）\\s]*)?(' + Object.keys(SECTION_NAMES).join('|') + ')[：:\\s]*(.*)$')

function splitEntries(lines: string[], kind: 'education' | 'experience' | 'projects'): string[][] {
  const entries: string[][] = []
  let current: string[] = []
  const entity = kind === 'education' ? /(?:大学|学院|学校|University|College)/i
    : kind === 'experience' ? /(?:公司|集团|工作室)/ : /(?:项目|平台|系统)$/
  for (const line of lines) {
    const hasDate = DATE_RANGE.test(line)
    const previousHasDate = current.some(value => DATE_RANGE.test(value))
    const plain = plainText(line)
    const headline = plain.length < 70 && !/[。；;]/.test(plain) && !/^[•·\-*]|^(负责|参与|协助|完成|使用|通过)/.test(plain) && entity.test(plain)
    if (current.length && ((hasDate && previousHasDate) || (headline && current.length > 1 && current.some(value => entity.test(value))))) {
      entries.push(current)
      current = []
    }
    current.push(line)
  }
  if (current.length) entries.push(current)
  return entries
}

function labeledValue(text: string, labels: string): string {
  return text.match(new RegExp('(?:' + labels + ')[：:\\s]+([^\\n|｜]+)'))?.[1].trim() || ''
}

function plainText(value: string): string {
  return value.replace(/^#{1,6}\s+/, '').replace(/\*\*/g, '').trim()
}

function headlineParts(value: string): string[] {
  return plainText(value).replace(DATE_RANGE, '').split(/[|｜]/).map(part => part.trim()).filter(Boolean)
}

function buildPrefill(text: string): { prefill: Partial<ResumeData>; needsReview: boolean } {
  const sections: Record<string, string[]> = { basic: [], education: [], experience: [], projects: [], skills: [], selfEvaluation: [] }
  const menuSections: MenuSection[] = [{ ...DEFAULT_RESUME_DATA.menuSections[0] }]
  const customData: ResumeData['customData'] = {}
  let section = 'basic'
  let recognizedSections = 0
  for (const line of text.split('\n').map(value => value.trim())) {
    const plain = plainText(line)
    // A printed heading can use tracking that PDF readers expose as spaces.
    const joined = plain.replace(/\s+/g, '')
    const heading = (Object.hasOwn(SECTION_NAMES, joined) ? joined : plain).match(HEADING)
    const customHeading = /^#\s+/.test(line) && recognizedSections > 0 && plain.length <= 24
    if (heading || customHeading) {
      const title = heading?.[1] || plain
      const mapped = SECTION_NAMES[title] || 'custom'
      const existing = menuSections.find(item => item.title === title)
      section = mapped === 'basic' ? 'basic' : existing?.id || (mapped === 'custom' || menuSections.some(item => item.id === mapped) ? 'custom-' + crypto.randomUUID() : mapped)
      if (!existing && mapped !== 'basic') {
        const standard = DEFAULT_RESUME_DATA.menuSections.find(item => item.id === section)
        menuSections.push({ id: section, title, icon: standard?.icon || 'file', enabled: true, order: menuSections.length })
        sections[section] = []
      }
      recognizedSections++
      if (heading?.[2]) sections[section].push(heading[2])
    } else sections[section].push(section === 'basic' ? plain : line)
  }
  for (const item of menuSections.filter(item => item.id.startsWith('custom-'))) {
    customData[item.id] = [{ id: crypto.randomUUID(), title: '', subtitle: '', dateRange: '', description: sections[item.id].join('\n').trim(), visible: true }]
  }
  for (const item of DEFAULT_RESUME_DATA.menuSections) {
    if (!menuSections.some(section => section.id === item.id)) menuSections.push({ ...item, order: menuSections.length })
  }
  const header = sections.basic.join('\n')
  const explicitName = labeledValue(header, '姓名').split(/\s/)[0]
  const name = explicitName || sections.basic.filter(Boolean).slice(0, 5).find(line => /^[\u4e00-\u9fff]{2,4}$/.test(line) && !/简历|求职|信息|大学|学院|工程|经理|地址/.test(line)) || ''
  const basic = {
    ...structuredClone(DEFAULT_RESUME_DATA.basic), name,
    title: labeledValue(header, '求职意向|应聘职位|目标岗位|应聘岗位') || sections.basic.find(line => line !== name && line.length < 40 && /实习生|工程师|产品经理|设计师/.test(line)) || '',
    email: text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] || '',
    phone: text.match(/(?:\+?86[ -]?)?1[3-9]\d(?:[ -]?\d){8}\b/)?.[0] || '',
    location: labeledValue(header, '现居住地|所在地|居住地|地址|地点|城市'),
    age: header.match(/年龄[：:\s]*(\d{1,2}岁?)/)?.[1] || '',
  }
  const education: Education[] = splitEntries(sections.education.filter(Boolean), 'education').map(lines => {
    const body = lines.map(plainText).join('\n')
    const dates = body.match(DATE_RANGE)
    const headline = lines.find(line => headlineParts(line).length && !/^(专业|主修课程|课程)[：:]/.test(plainText(line))) || ''
    const parts = headlineParts(headline)
    const school = body.match(/[A-Za-z\u4e00-\u9fff]{2,45}(?:大学|学院|学校)/)?.[0] || labeledValue(body, '学校|院校') || parts[0] || ''
    const major = labeledValue(body, '专业') || (parts.length > 1 ? parts.find(part => part !== school && !/博士|硕士|本科|专科|大专|学士/.test(part)) : '') || ''
    const degree = body.match(/博士|硕士|本科|专科|大专|学士/)?.[0] || ''
    const courses = labeledValue(body, '主修课程|课程')
    const description = lines.filter(line => line !== headline && plainText(line) !== school && plainText(line) !== major && plainText(line) !== degree && !/^主修课程[：:]/.test(line) && !/^专业[：:]/.test(line) && plainText(line) !== dates?.[0]).map(plainText).join('\n')
    return { id: crypto.randomUUID(), school, major, degree, courses, description, startDate: dates?.[1] || '', endDate: dates?.[2] || '' }
  })
  const experience: Experience[] = splitEntries(sections.experience.filter(Boolean), 'experience').map(lines => {
    const body = lines.map(plainText).join('\n')
    const companyLine = lines.find(line => /(?:公司|集团|工作室)/.test(line) && !/^[•·\-*]|^(负责|参与|协助)/.test(plainText(line))) || ''
    const parts = headlineParts(companyLine)
    const company = parts.find(part => /公司|集团|工作室/.test(part)) || ''
    const position = labeledValue(body, '职位|岗位|职务') || parts.find(part => part !== company) || ''
    const date = body.match(DATE_RANGE)?.[0] || ''
    const details = lines.filter(line => line !== companyLine && plainText(line) !== date && plainText(line).replace(/^(?:职位|岗位|职务)[：:]\s*/, '') !== position).join('\n')
    return { id: crypto.randomUUID(), company, position, date, details, visible: true }
  })
  const projects: Project[] = splitEntries(sections.projects.filter(Boolean), 'projects').map(lines => {
    const body = lines.map(plainText).join('\n')
    const date = body.match(DATE_RANGE)?.[0] || ''
    const nameLine = lines.find(line => plainText(line).replace(DATE_RANGE, '').trim() && !/^(角色|担任角色|项目角色)[：:]/.test(plainText(line))) || ''
    const parts = headlineParts(nameLine)
    const name = labeledValue(body, '项目名称|项目名') || parts[0] || ''
    const role = labeledValue(body, '担任角色|项目角色|角色') || parts.slice(1).join(' · ')
    const description = lines.filter(line => line !== nameLine && plainText(line) !== date && plainText(line).replace(/^(?:角色|担任角色|项目角色)[：:]\s*/, '') !== role && !/^项目名(?:称)?[：:]/.test(plainText(line))).join('\n')
    return { id: crypto.randomUUID(), name, role, date, description, visible: true }
  })
  return {
    prefill: { basic, education, experience, projects, customData, menuSections, skillContent: sections.skills.join('\n').trim(), selfEvaluationContent: sections.selfEvaluation.join('\n').trim() },
    needsReview: !name || recognizedSections < 2,
  }
}

export async function readResume(file: File, signal: AbortSignal): Promise<{ parsed: ParsedResume; bytes: ArrayBuffer }> {
  if (!/\.(pdf|docx)$/i.test(file.name)) throw new Error('请选择 PDF 或 Word（.docx）文件。旧版 .doc 请先另存为 .docx。')
  if (file.size === 0 || file.size > MAX_FILE_BYTES) throw new Error('请选择大小在 10 MB 以内的完整简历文件。')
  signal.throwIfAborted()
  const bytes = await file.arrayBuffer()
  signal.throwIfAborted()
  const signature = new TextDecoder('latin1').decode(bytes.slice(0, 1024))
  let text = ''
  let pages: number | undefined
  let importedFontSize: number | undefined
  if (/\.pdf$/i.test(file.name)) {
    if (!signature.includes('%PDF-')) throw new Error('这个文件的内容与 PDF 格式不符，请重新选择。')
    const pdfjs = await import('pdfjs-dist')
    const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default
    const task = pdfjs.getDocument({ data: bytes.slice(0) })
    const abort = () => { void task.destroy() }
    signal.addEventListener('abort', abort, { once: true })
    try {
      const document = await task.promise
      pages = document.numPages
      if (pages > 20) throw new Error('这份 PDF 超过 20 页，请上传简历部分后重试。')
      const paragraphs: string[] = []
      const fontSizes: number[] = []
      for (let number = 1; number <= pages; number++) {
        signal.throwIfAborted()
        const page = await document.getPage(number)
        const content = await page.getTextContent()
        // Some PDF fonts map ordinary Chinese characters to equivalent Kangxi radicals.
        const items = content.items.filter(item => 'str' in item).map(item => ({
          ...item, str: item.str.replace(/[\u2f00-\u2fd5]/gu, char => char.normalize('NFKC')),
        }))
        const parsed = parsePdfPage(items)
        paragraphs.push(parsed.text)
        fontSizes.push(parsed.bodySize * 794 / page.getViewport({ scale: 1 }).width)
        page.cleanup()
      }
      text = paragraphs.join('\n')
      fontSizes.sort((a, b) => a - b)
      importedFontSize = Math.max(10, Math.min(18, Math.round(fontSizes[Math.floor(fontSizes.length / 2)])))
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof Error && error.name === 'PasswordException') throw new Error('这份 PDF 设置了密码，请解除密码后重新上传。')
      if (error instanceof Error && ['InvalidPDFException', 'MissingPDFException', 'UnknownErrorException'].includes(error.name)) throw new Error('这份 PDF 无法读取，请确认文件完整，或重新导出后上传。')
      throw error
    } finally {
      signal.removeEventListener('abort', abort)
      await task.destroy()
    }
  } else {
    if (new Uint8Array(bytes)[0] !== 0x50 || new Uint8Array(bytes)[1] !== 0x4b) throw new Error('这个文件的内容与 Word 格式不符，请重新选择。')
    const mammoth = await import('mammoth/mammoth.browser')
    try {
      const result = await mammoth.default.convertToHtml({ arrayBuffer: bytes })
      text = docxHtmlToMarkdown(result.value)
    } catch {
      throw new Error('这份 Word 文件无法读取，请确认文件完整，或另存为 PDF 后上传。')
    }
  }
  signal.throwIfAborted()
  text = text.replace(/\r\n/g, '\n').replace(/[\t ]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  if (text.replace(/[\s\d\p{P}\p{S}]/gu, '').length < 15 || text.length < 40) {
    throw new Error('没有读到足够的简历正文。扫描件请先识别为可复制文字的 PDF，或上传 Word 文件。')
  }
  if (text.length > 100_000) throw new Error('这份文件的正文过长，请仅保留简历内容后上传。')
  const { prefill, needsReview } = buildPrefill(text)
  if (importedFontSize) prefill.globalSettings = {
    ...DEFAULT_RESUME_DATA.globalSettings, baseFontSize: importedFontSize,
    headerSize: Math.round(importedFontSize * 1.3), subheaderSize: Math.round(importedFontSize * 1.1),
  }
  return { parsed: { text, pages, prefill, needsReview }, bytes }
}
