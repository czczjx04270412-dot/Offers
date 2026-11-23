import type { ResumeData } from '@resume/types/resume'
import { normalizeResumeMarkdown } from './resume-markdown'
import { getBasicContactItems, formatBasicField } from '@resume/utils/formatBasicField'

const escape = (value: string | undefined) => (value || '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!))
const line = (parts: (string | undefined)[]) => parts.filter(Boolean).map(value => escape(value)).join(' · ')

async function wordPhoto(src: string): Promise<string> {
  if (!src || /^data:image\/(?:png|jpeg);base64,/i.test(src)) return src
  if (!/^data:image\//i.test(src)) throw new Error('头像格式暂不支持导出，请在编辑器中重新上传图片。')
  const image = new Image()
  image.src = src
  try { await image.decode() } catch { throw new Error('头像无法读取，请在编辑器中重新上传图片后下载。') }
  const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('头像暂时无法转换，请稍后重试下载。')
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/png')
}

/** A real, editable OOXML document made from the latest confirmed data. */
export async function createResumeWordBlob(resume: ResumeData): Promise<Blob> {
  const [{ Document, Packer }, { htmlToContent }, { getProcessor }, { default: gfm }] = await Promise.all([
    import('docx'), import('docx/html'), import('bytemd'), import('@bytemd/plugin-gfm'),
  ])
  const processor = getProcessor({ plugins: [gfm()] })
  const photoSource = resume.menuSections.some(section => section.id === 'basic' && section.enabled) && resume.basic.photoConfig.visible !== false
    ? await wordPhoto(resume.basic.photo) : ''
  const body = (value = '') => String(processor.processSync(normalizeResumeMarkdown(value)))
  const entry = (title: string, subtitle: (string | undefined)[], text: string) => `<h3>${escape(title)}</h3><p>${line(subtitle)}</p>${body(text)}`
  const photo = (src: string, width: number, height: number) => /^data:image\/(?:png|jpeg);base64,/i.test(src)
    ? `<p><img src="${escape(src)}" width="${Math.min(200, width)}" height="${Math.min(200, height)}" /></p>` : ''
  const sections = [...resume.menuSections].filter(section => section.enabled).sort((a, b) => a.order - b.order).map(section => {
    let content = ''
    switch (section.id) {
      case 'basic': {
        const info = resume.basic
        const fields = [...getBasicContactItems(info).map(item => item.text),
          ...info.customFields.filter(field => field.visible !== false && field.value).map(field => formatBasicField(field.value, field.displayLabel === false ? '' : field.label))]
        return `<h1>${escape(info.name)}</h1><p>${escape(info.title)}</p><p>${line(fields)}</p>`
          + photo(photoSource, info.photoConfig.width || 80, info.photoConfig.height || 100)
      }
      case 'education': content = resume.education.filter(item => item.visible !== false).map(item => entry(item.school,
        [item.major, item.degree, [item.startDate, item.endDate].filter(Boolean).join(' — ')], item.description || '')
        + (item.gpa ? `<p>GPA：${escape(item.gpa)}</p>` : '') + (item.courses ? `<p>相关课程：${escape(item.courses)}</p>` : '')).join(''); break
      case 'experience': content = resume.experience.filter(item => item.visible !== false).map(item => entry(item.company, [item.position, item.date], item.details)).join(''); break
      case 'projects': content = resume.projects.filter(item => item.visible !== false).map(item => entry(item.name, [item.role, item.date], item.description)
        + (item.link ? `<p>${escape(item.linkLabel || '项目链接')}：${escape(item.link)}</p>` : '')).join(''); break
      case 'skills': content = body(resume.skillContent); break
      case 'selfEvaluation': content = body(resume.selfEvaluationContent); break
      default: content = (resume.customData[section.id] || []).filter(item => item.visible !== false).map(item => entry(item.title, [item.subtitle, item.dateRange], item.description)).join('')
    }
    return content.trim() ? `<h2>${escape(section.title)}</h2>${content}` : ''
  }).join('')
  const color = /^#[0-9a-f]{6}$/i.test(resume.globalSettings.themeColor || '') ? resume.globalSettings.themeColor! : '#2e5995'
  const doc = new Document({ title: resume.title, creator: 'KNOWVIA',
    styles: { default: { document: { run: { font: 'Microsoft YaHei', size: 22 }, paragraph: { spacing: { after: 100, line: 300 } } } } },
    sections: [{ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 700, bottom: 700, left: 800, right: 800 } } },
      children: [...htmlToContent(sections, { stylesheet: `h1{font-size:24pt;margin-bottom:8pt}h2{font-size:14pt;color:${color};margin-top:14pt;margin-bottom:6pt}h3{font-size:11pt;margin-bottom:4pt}p,li{font-size:11pt}table{width:100%;border-collapse:collapse}td,th{border:1px solid #cccccc;padding:5pt}` })] }],
  })
  return Packer.toBlob(doc)
}

export async function downloadResumeWord(resume: ResumeData): Promise<void> {
  const blob = await createResumeWordBlob(resume)
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${(resume.basic.name || resume.title || '简历').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 80)}-优化简历.docx`
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
