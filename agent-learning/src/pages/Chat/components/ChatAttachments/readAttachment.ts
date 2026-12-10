import type { ChatAttachment } from '@learning/types/chat'

const textFormats = ['txt', 'md', 'csv', 'tsv', 'json', 'log', 'yaml', 'yml', 'xml', 'html', 'css', 'js', 'ts', 'py', 'sql']
const documents = [...textFormats, 'pdf', 'docx']
const images = ['png', 'jpg', 'jpeg', 'webp', 'gif']
export const attachmentAccept = [...documents, 'zip', ...images].map(format => '.' + format).join(',')

const maxFileBytes = 15 * 1024 * 1024
const maxTextLength = 24_000

function extension(name: string) {
  return name.split('.').at(-1)?.toLowerCase() ?? ''
}

async function zipEntries(bytes: Uint8Array, pick: (name: string) => boolean) {
  const { unzipSync } = await import('fflate')
  let entries = 0
  let expanded = 0
  return Object.entries(unzipSync(bytes, { filter: info => {
    if (++entries > 256) throw new Error('压缩包文件太多，请拆分后再上传。')
    if (!pick(info.name)) return false
    expanded += info.originalSize
    if (info.originalSize > maxFileBytes || expanded > 24 * 1024 * 1024) {
      throw new Error('压缩包解压后的内容过大，请拆分后再上传。')
    }
    return true
  } }))
}

async function readDocument(name: string, bytes: Uint8Array) {
  const format = extension(name)
  if (format === 'docx') {
    const [, contents] = (await zipEntries(bytes, entry => entry === 'word/document.xml'))[0] ?? []
    if (!contents) throw new Error('无法读取这个 Word 文档。')
    const xml = new TextDecoder().decode(contents)
    if (/<!DOCTYPE/i.test(xml)) throw new Error('这份 Word 的格式不受支持。')
    const document = new DOMParser().parseFromString(xml, 'application/xml')
    if (document.querySelector('parsererror')) throw new Error('无法读取这个 Word 文档。')
    return Array.from(document.getElementsByTagNameNS('*', 'p'), paragraph =>
      Array.from(paragraph.getElementsByTagNameNS('*', 't'), part => part.textContent ?? '').join('')).join('\n')
  }
  if (format === 'pdf') {
    const [pdfjs, worker] = await Promise.all([
      import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ])
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default
    const task = pdfjs.getDocument({ data: bytes })
    try {
      const pdf = await task.promise
      if (pdf.numPages > 50) throw new Error('PDF 超过 50 页，请拆分后上传。')
      const pages: string[] = []
      for (let number = 1; number <= pdf.numPages; number++) {
        const page = await pdf.getPage(number)
        const { items } = await page.getTextContent()
        const text = items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim()
        if (text) pages.push(text)
        page.cleanup()
      }
      return pages.join('\n\n')
    } finally {
      await task.destroy()
    }
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

async function readZip(bytes: Uint8Array) {
  const entries = await zipEntries(bytes, name => !name.startsWith('__MACOSX/') && documents.includes(extension(name)))
  if (!entries.length) throw new Error('ZIP 中没有可读取的 PDF、DOCX 或文本文件。')
  if (entries.length > 16) throw new Error('ZIP 最多读取 16 份文档，请拆分后上传。')
  const sections = []
  for (const [name, data] of entries) {
    const text = (await readDocument(name, data)).trim()
    if (text) sections.push(`[ZIP 内文件 ${name}]\n${text}`)
    if (sections.join('\n\n').length > maxTextLength) throw new Error('ZIP 中文档正文过长，请拆分后上传。')
  }
  if (!sections.length) throw new Error('ZIP 内的文档没有可提取的文字。')
  return sections.join('\n\n')
}

async function readImage(file: File) {
  const image = await createImageBitmap(file).catch(() => { throw new Error('无法读取这张图片，请确认文件完整后重试。') })
  try {
    const scale = Math.min(1, 2048 / Math.max(image.width, image.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.width * scale))
    canvas.height = Math.max(1, Math.round(image.height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('浏览器暂时无法读取图片。')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    for (const quality of [.87, .75, .6, .45]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality)
      if (dataUrl.startsWith('data:image/jpeg;base64,') && dataUrl.length <= 900_000) return dataUrl
    }
    throw new Error('图片过大，请缩小尺寸后重新上传。')
  } finally {
    image.close()
  }
}

export async function readAttachment(file: File): Promise<ChatAttachment> {
  if (!file.size || file.size > maxFileBytes) throw new Error('请选择 15 MB 以内的非空文件。')
  const name = file.name.trim()
  if (!name || name.length > 180) throw new Error('文件名过长，请缩短后重新上传。')
  const format = extension(name)
  if (images.includes(format)) return { kind: 'image', name, dataUrl: await readImage(file) }
  if (format !== 'zip' && !documents.includes(format)) throw new Error('暂不支持这种文件格式。')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const text = (format === 'zip' ? await readZip(bytes) : await readDocument(name, bytes)).trim()
  if (!text || text.includes('\u0000')) throw new Error('没有读到可用文字。扫描件可以上传图片。')
  if (text.length > maxTextLength) throw new Error('正文超过 24,000 字符，请拆分后上传。')
  return { kind: 'document', name, text }
}
