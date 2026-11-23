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
const SCHOOL_NAME = /^(?:[\u4e00-\u9fff·]{2,45}(?:大学|学院|学校)|[A-Za-z][A-Za-z .&'-]{1,70} (?:University|College))(?=$|[\s·•|｜，,（(：:–—-])/i
const DEGREE = /博士|硕士|本科|专科|大专|学士/
const NARRATIVE_START = /^(?:参与|负责|协助|完成|曾|在|与|通过|使用|擅长|熟悉|我(?:在|曾|负责|参与|擅长))/u
const ROLE_TITLE = /应用开发|软件开发|前端开发|后端开发|全栈|运营|数据分析|\b(?:developer|engineer|manager|designer|analyst|intern)\b/iu

const SECTION_NAMES: Record<string, string> = {
  教育背景: 'education', 教育经历: 'education', 学习经历: 'education',
  工作经历: 'experience', 工作经验: 'experience', 实习经历: 'experience', 实习经验: 'experience', 实践经历: 'experience',
  项目经历: 'projects', 项目经验: 'projects',
  专业技能: 'skills', 个人技能: 'skills', 技能特长: 'skills', 技能清单: 'skills',
  自我评价: 'selfEvaluation', 个人总结: 'selfEvaluation', 个人简介: 'selfEvaluation', 个人优势: 'selfEvaluation',
  求职定位: 'custom', 岗位匹配能力: 'custom',
  基本信息: 'basic', 个人信息: 'basic', 联系方式: 'basic',
}
const HEADING = new RegExp('^(?:[一二三四五六七八九十0-9]+[、.．)）\\s]*)?(' + Object.keys(SECTION_NAMES).join('|') + ')(?:\\s*[：:]\\s*(.*))?$')

function headingLevel(line: string): number {
  return line.match(/^(#{1,6})\s+/)?.[1].length ?? 0
}

function entryHeadline(line: string): boolean {
  const plain = plainText(line)
  const name = plain.replace(DATE_RANGE, '').trim()
  return plain.length <= 125 && !!name && !/[。；;]/.test(name)
    && !/^(?:[•·●*\-]|\d+[.、)）]|负责|参与|协助|完成|使用|通过)/.test(name)
}

function splitEntries(lines: string[], kind: 'education' | 'experience' | 'projects'): string[][] {
  const entries: string[][] = []
  let current: string[] = []
  const entity = kind === 'education' ? /(?:大学|学院|学校|University|College)/i
    : kind === 'experience' ? /(?:公司|集团|工作室)/ : /(?:项目|平台|系统)$/
  let entryLevel = 0
  for (const [index, line] of lines.entries()) {
    const plain = plainText(line)
    const level = headingLevel(line)
    const date = plain.match(DATE_RANGE)?.[0]
    const hasDate = !!date
    const sibling = !!level && (!entryLevel || level <= entryLevel)
    const entityTitle = entity.test(plain.replace(DATE_RANGE, '').trim())
    const title = entryHeadline(line)
    const following = lines[index + 1] ?? ''
    const pairedTitle = kind === 'experience' && sibling && !hasDate
      && headingLevel(following) >= level && entryHeadline(following) && DATE_RANGE.test(following)
    const styledTitle = /^\*\*[^*]+\*\*$/.test(line)
    const datedTitle = !!date && plain.endsWith(date) && !/[：:]/.test(plain)
    const followingText = plainText(following)
    const separateDate = followingText === followingText.match(DATE_RANGE)?.[0]
    const labeledDetail = /^(?:项目经历|工作内容|职责|主要职责|项目内容|项目名称|项目名|角色|岗位|职位|职务|成果|主修课程|课程|专业)\s*[：:]/.test(plain)
    const nested = !!level && !!entryLevel && level > entryLevel
    const newEntry = title && !labeledDetail && !nested && (
      hasDate && (sibling || styledTitle || entityTitle || datedTitle)
      || pairedTitle
      || sibling && (kind === 'projects' || entityTitle)
      || styledTitle && entityTitle
      || separateDate
      || entityTitle && kind === 'education' && (!!compactEducation(plain)
        || /^(?:[\p{L} .]{2,45})(?:大学|学院|学校|University|College)(?:$|\s*[|｜–—-])/iu.test(plain))
      || entityTitle && kind === 'experience' && plain.length < 70
    )
    // Treat consecutive employer and position lines as a single heading.
    const prior = current[0] ?? ''
    const continuesTitle = current.length === 1 && kind !== 'projects' && (
      !DATE_RANGE.test(prior) && (headingLevel(prior) > 0 || entity.test(plainText(prior))) && hasDate && !pairedTitle && !entityTitle
      || kind === 'experience' && DATE_RANGE.test(prior) && !entity.test(plainText(prior)) && !hasDate && entityTitle
    )
    const priorText = plainText(prior)
    const startsWithDate = current.length === 1 && priorText === priorText.match(DATE_RANGE)?.[0]
    if (current.length && newEntry && !continuesTitle && !startsWithDate) {
      entries.push(current)
      current = []
      entryLevel = 0
    }
    if (!current.length || startsWithDate) entryLevel = level
    current.push(line)
  }
  if (current.length) entries.push(current)
  return entries
}

function labeledValue(text: string, labels: string): string {
  return text.match(new RegExp('(?:' + labels + ')[：:\\s]+([^\\n|｜]+)'))?.[1].trim() || ''
}

function plainText(value: string): string {
  return value.replace(/^#{1,6}\s+/, '').replace(/(?<!\\)\*\*/gu, '')
    .replace(/(\\+)\*/gu, (match, backslashes: string) =>
      backslashes.length % 2 ? backslashes.slice(0, (backslashes.length - 1) / 2) + '*' : match).trim()
}

function headlineParts(value: string, datedEntry = false): string[] {
  const headline = plainText(value).replace(DATE_RANGE, '')
  return headline.split(datedEntry && !/[|｜]/u.test(headline) ? /\s+[–—-]\s+/u : /[|｜]/u).map(part => part.trim()).filter(Boolean)
}

function compactEducation(line: string) {
  const school = line.match(SCHOOL_NAME)?.[0]
  if (!school || NARRATIVE_START.test(line)) return
  const remainder = line.slice(school.length)
  const dates = remainder.match(DATE_RANGE)
  const fields = remainder.replace(DATE_RANGE, '').split(/[·•|｜，,]/u)
  const degree = fields.some(part => /(?:博士|硕士)(?:研究生)?\s*$|(?:本科|专科|大专|学士)\s*$/u.test(part))
  if (!dates && !degree || dates && !remainder.trim().endsWith(dates[0])) return
  if (!degree && /实习生|工程师|助理|导师|研究员|教师/u.test(remainder)) return
  const major = fields
    .map(part => part.trim().replace(/^专业\s*[：:]\s*/u, '').replace(/(?:博士|硕士)(?:研究生)?|本科|专科|大专|学士/u, '').replace(/^[\s–—-]+|[\s–—-]+$/g, ''))
    .find(part => part && !/^(?:GPA|绩点|排名|主修课程|课程|学位|学历)/iu.test(part)) || ''
  return { school, major }
}

function educationDateKey(value: string): string {
  const date = value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase()
  if (/^(?:至今|现在|present)$/u.test(date)) return 'present'
  const [, year, month] = date.match(/^(\d{4})(?:[./年-](\d{1,2})月?)?$/u) ?? []
  return month ? year + '.' + Number(month) : date
}

function buildPrefill(text: string): { prefill: Partial<ResumeData>; needsReview: boolean } {
  const sections: Record<string, string[]> = { basic: [], education: [], experience: [], projects: [], skills: [], selfEvaluation: [] }
  const menuSections: MenuSection[] = [{ ...DEFAULT_RESUME_DATA.menuSections[0] }]
  const headerEducation: string[] = []
  const customData: ResumeData['customData'] = {}
  let section = 'basic'
  let sectionLevel = 0
  let entryLevel = 0
  let recognizedSections = 0
  for (const line of text.split('\n').map(value => value.trim())) {
    const plain = plainText(line)
    // A printed heading can use tracking that PDF readers expose as spaces.
    const joined = plain.replace(/\s+/g, '')
    const level = headingLevel(line)
    const entrySection = ['education', 'experience', 'projects'].includes(section)
    const nested = entrySection && entryLevel > 0 && level > entryLevel
    const heading = nested ? null : (Object.hasOwn(SECTION_NAMES, joined) ? joined : plain).match(HEADING)
    const outsideEntries = !entrySection || level < sectionLevel || level === sectionLevel && (
      entryLevel > sectionLevel || sections[section].some(value => /^\*\*[^*]+\*\*$/.test(value))
    )
    const customHeading = level > 0 && (!sectionLevel || level <= sectionLevel) && recognizedSections > 0
      && plain.length <= 24 && !DATE_RANGE.test(plain) && outsideEntries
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
      sectionLevel = level
      entryLevel = 0
      recognizedSections++
      if (heading?.[2]) sections[section].push(heading[2])
    } else if (section === 'basic' && compactEducation(plain)) {
      headerEducation.push(line)
    } else {
      if (entrySection && level && (!entryLevel || level < entryLevel)) entryLevel = level
      sections[section].push(section === 'basic' ? plain : line)
    }
  }
  if (headerEducation.length) {
    if (!menuSections.some(section => section.id === 'education')) {
      const educationSection = DEFAULT_RESUME_DATA.menuSections.find(section => section.id === 'education')!
      menuSections.splice(1, 0, { ...educationSection, enabled: true })
      menuSections.forEach((section, order) => { section.order = order })
      recognizedSections++
    }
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
  const headerLines = sections.basic.filter(Boolean)
  const nameIndex = name ? headerLines.findIndex(line => line === name || labeledValue(line, '姓名').split(/\s/)[0] === name) : -1
  const adjacent = nameIndex >= 0 ? headerLines[nameIndex + 1] || '' : ''
  const subtitle = adjacent.length <= 70 && !/@|\d{5,}|[。！？]|^(?:https?:|简历|个人简历|联系方式|电话|邮箱|现居|地址|年龄|姓名)/u.test(adjacent)
    && !SCHOOL_NAME.test(adjacent) ? adjacent : ''
  const standardTitle = /实习生|工程师|产品经理|设计师/u
  const basic = {
    ...structuredClone(DEFAULT_RESUME_DATA.basic), name,
    title: labeledValue(header, '求职意向|应聘职位|目标岗位|应聘岗位')
      || (!NARRATIVE_START.test(subtitle) && (ROLE_TITLE.test(subtitle) || standardTitle.test(subtitle)) ? subtitle : '')
      || headerLines.find(line => line !== name && line.length < 40 && !NARRATIVE_START.test(line) && standardTitle.test(line)) || '',
    email: text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] || '',
    phone: text.match(/(?:\+?86[ -]?)?1[3-9]\d(?:[ -]?\d){8}\b/)?.[0] || '',
    location: labeledValue(header, '现居住地|所在地|居住地|地址|地点|城市'),
    age: header.match(/年龄[：:\s]*(\d{1,2}岁?)/)?.[1] || '',
  }
  const educationEntries = [...headerEducation.map(line => [line]), ...splitEntries(sections.education.filter(Boolean), 'education')]
  const education: Education[] = educationEntries.map(lines => {
    const body = lines.map(plainText).join('\n')
    const dates = body.match(DATE_RANGE)
    const headline = lines.find(line => headlineParts(line).length && !/^(专业|主修课程|课程)[：:]/.test(plainText(line))) || ''
    const parts = headlineParts(headline, !!dates)
    const compact = compactEducation(plainText(headline))
    const school = compact?.school || body.match(/[A-Za-z\u4e00-\u9fff]{2,45}(?:大学|学院|学校)/)?.[0] || labeledValue(body, '学校|院校') || parts[0] || ''
    const major = labeledValue(body, '专业') || compact?.major
      || (parts.length > 1 ? parts.find(part => part !== school && !DEGREE.test(part)) : '') || ''
    const degree = body.match(DEGREE)?.[0] || ''
    const courses = labeledValue(body, '主修课程|课程')
    const description = lines.filter(line => line !== headline && plainText(line) !== school && plainText(line) !== major && plainText(line) !== degree && !/^主修课程[：:]/.test(line) && !/^专业[：:]/.test(line) && plainText(line) !== dates?.[0]).join('\n')
    return { id: crypto.randomUUID(), school, major, degree, courses, description, startDate: dates?.[1] || '', endDate: dates?.[2] || '' }
  })
  const educationKey = (item: Education) => JSON.stringify(
    [...[item.school, item.major, item.degree].map(value => value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase()),
      educationDateKey(item.startDate), educationDateKey(item.endDate)],
  )
  const explicitEducation = new Set(education.slice(headerEducation.length).map(educationKey))
  const uniqueEducation = education.filter((item, index) => index >= headerEducation.length || !explicitEducation.has(educationKey(item)))
  const experience: Experience[] = splitEntries(sections.experience.filter(Boolean), 'experience').map(lines => {
    const body = lines.map(plainText).join('\n')
    const firstLine = lines[0]
    const isCompany = (line: string) => entryHeadline(line) && /(?:公司|集团|工作室)/.test(plainText(line))
    const roleBeforeCompany = DATE_RANGE.test(firstLine) && !isCompany(firstLine) && isCompany(lines[1] ?? '')
    const companyLine = roleBeforeCompany ? lines[1]
      : entryHeadline(firstLine) && (headingLevel(firstLine) || DATE_RANGE.test(firstLine)) ? firstLine
      : lines.find(isCompany) || ''
    const parts = headlineParts(companyLine, DATE_RANGE.test(companyLine))
    const companyIndex = parts.findIndex(part => /公司|集团|工作室/.test(part))
    // Pipe headings can put the role first. Date-bearing dash headings can start with a brand before the legal company name.
    const compoundCompany = companyIndex > 0 && !/[|｜]/u.test(companyLine) && parts.length > companyIndex + 1
    const company = compoundCompany ? parts.slice(0, companyIndex + 1).join(' - ') : parts[companyIndex] || parts[0] || ''
    const date = body.match(DATE_RANGE)?.[0] || ''
    const following = companyLine === firstLine ? lines[1] ?? '' : ''
    const roleLine = entryHeadline(following) && (
      !DATE_RANGE.test(companyLine) && DATE_RANGE.test(following) && headingLevel(following) > 0
      || !headingLevel(following) && /^(?:[\w\u4e00-\u9fff /·-]{1,35})(?:实习生|工程师|经理|设计师|运营|负责人)$/.test(plainText(following))
    ) ? following : ''
    const position = labeledValue(body, '职位|岗位|职务')
      || (compoundCompany ? parts[companyIndex + 1] : parts.find((_, index) => index !== Math.max(0, companyIndex)))
      || headlineParts(roleBeforeCompany ? firstLine : roleLine)[0] || ''
    const details = lines.filter(line => line !== companyLine && !(roleBeforeCompany && line === firstLine) && plainText(line) !== date
      && (!position || plainText(line).replace(DATE_RANGE, '').trim().replace(/^(?:职位|岗位|职务)[：:]\s*/, '') !== position)).join('\n')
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
    prefill: { basic, education: uniqueEducation, experience, projects, customData, menuSections, skillContent: sections.skills.join('\n').trim(), selfEvaluationContent: sections.selfEvaluation.join('\n').trim() },
    needsReview: !name || recognizedSections < 2 || !!subtitle && !basic.title || headerLines.some(line => SCHOOL_NAME.test(line)),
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
  let importedNameSize: number | undefined
  let importedHeadingSize: number | undefined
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
        const scale = 96 / 72
        fontSizes.push(parsed.bodySize * scale)
        if (number === 1) {
          if (parsed.nameSize && parsed.headerSize && parsed.nameSize > parsed.headerSize) importedNameSize = Math.round(parsed.nameSize * scale)
          if (parsed.headerSize) importedHeadingSize = Math.round(parsed.headerSize * scale)
        }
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
    headerSize: importedHeadingSize || Math.round(importedFontSize * 1.3), subheaderSize: importedFontSize,
    ...(importedNameSize && { nameSize: importedNameSize }),
  }
  return { parsed: { text, pages, prefill, needsReview }, bytes }
}
