export class ResumePdfOverflowError extends Error {
  readonly pages: number
  constructor(pages: number) {
    super('当前模板实际排版为 ' + pages + ' 页，请精简经历或项目描述后重试。')
    this.name = 'ResumePdfOverflowError'
    this.pages = pages
  }
}

// Capture the selected template at its natural size. Measured widths/heights would
// freeze screen line breaks and stop Chromium from fragmenting content for print.
const paint = [
  'display', 'box-sizing', 'font-family', 'font-weight', 'font-size', 'font-style',
  'line-height', 'letter-spacing', 'text-align', 'text-transform', 'text-decoration-line',
  'color', 'background-color', 'border-radius', 'margin', 'padding', 'white-space',
  'vertical-align', 'list-style-type', 'table-layout', 'border-collapse', 'object-fit',
]
const layout = [
  'width', 'height', 'max-width', 'min-width', 'position', 'left', 'right', 'top', 'bottom',
  'flex', 'flex-wrap', 'flex-direction', 'align-items', 'justify-content', 'gap',
  'grid-template-columns', 'opacity',
]
const printableTags = new Set(('div span main article section header footer aside h1 h2 h3 h4 h5 h6 p br hr ' +
  'ul ol li dl dt dd table caption thead tbody tfoot tr td th colgroup col blockquote pre code ' +
  'b strong i em s del u small sub sup kbd a img mark').split(' '))

async function embeddedPhoto(image: HTMLImageElement): Promise<string> {
  await image.decode()
  const width = image.naturalWidth
  const height = image.naturalHeight
  const ratio = Math.min(1, 1200 / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * ratio))
  canvas.height = Math.max(1, Math.round(height * ratio))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('图片读取失败')
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/png')
}

async function snapshot(element: HTMLElement): Promise<string> {
  const images: Promise<void>[] = []
  function copy(node: Node): Node {
    if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent || '')
    if (!(node instanceof HTMLElement)) return document.createTextNode('')
    if (node instanceof HTMLInputElement && node.type === 'checkbox') {
      return document.createTextNode(node.checked ? '☑ ' : '☐ ')
    }
    const tag = node.localName
    if (['style', 'script', 'button', 'input', 'iframe'].includes(tag)) return document.createTextNode('')
    const style = getComputedStyle(node)
    if (style.display === 'none' && node !== element) return document.createTextNode('')
    const clone = document.createElement(printableTags.has(tag) ? tag : 'span')
    for (const key of paint) clone.style.setProperty(key, style.getPropertyValue(key))
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const key = 'border-' + side
      if (style.getPropertyValue(key + '-style') !== 'none') clone.style.setProperty(key, style.getPropertyValue(key))
    }
    for (const key of layout) clone.style.setProperty(key, node.style.getPropertyValue(key))
    // Rounded portrait containers crop only the picture. Text boxes stay open.
    if (node.childElementCount === 1 && node.firstElementChild instanceof HTMLImageElement) {
      clone.style.overflow = node.style.overflow
    }
    if (style.whiteSpace === 'nowrap') clone.style.whiteSpace = 'normal'
    if (style.whiteSpace === 'pre') clone.style.whiteSpace = 'pre-wrap'
    if (node === element) {
      clone.style.removeProperty('height')
      clone.style.removeProperty('width')
      clone.style.margin = '0'
      clone.style.borderRadius = '0'
    }
    for (const attr of ['start', 'colspan', 'rowspan']) {
      const value = node.getAttribute(attr)
      if (value && /^\d{1,3}$/.test(value)) clone.setAttribute(attr, value)
    }
    if (node instanceof HTMLAnchorElement && /^(https?:|mailto:|tel:)/i.test(node.protocol)) {
      clone.setAttribute('href', node.href)
    }
    if (node instanceof HTMLImageElement) {
      clone.setAttribute('alt', node.alt)
      if (!clone.style.width) clone.style.width = style.width
      if (!clone.style.height) clone.style.height = style.height
      images.push(embeddedPhoto(node).then(src => { clone.setAttribute('src', src) }))
    }
    for (const child of node.childNodes) clone.append(copy(child))
    return clone
  }
  const root = copy(element) as HTMLElement
  try { await Promise.all(images) } catch {
    throw new Error('简历图片读取失败。请重新上传照片或将外部图片保存后插入，再导出 PDF。')
  }
  return root.outerHTML
}

export async function requestResumePdf(element: HTMLElement, title: string, signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(45_000)
  const timeout = signal ? AbortSignal.any([signal, deadline]) : deadline
  timeout.throwIfAborted()
  const expired = new Promise<never>((_, reject) => timeout.addEventListener('abort', () => {
    reject(new Error('生成 PDF 超时，请检查图片和本地服务后重试。'))
  }, { once: true }))
  await Promise.race([document.fonts.ready, expired])
  const html = await Promise.race([snapshot(element), expired])
  if (new Blob([html]).size > 5_900_000) throw new Error('简历素材过大，请压缩图片或精简内容后重试。')
  const response = await fetch('/api/agent/resume/pdf', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: timeout,
    body: JSON.stringify({ html, title }),
  }).catch(() => { throw new Error('无法连接本地 PDF 服务，请确认本地官网服务已启动后重试。') })
  if (!response.ok) {
    const problem = await response.json().catch(() => null)
    if (problem?.code === 'PDF_TOO_LONG' && Number.isSafeInteger(problem.pages) && problem.pages > 2) {
      throw new ResumePdfOverflowError(problem.pages)
    }
    if (response.status === 413) throw new Error(problem?.message || '简历素材过大，请压缩图片或精简内容后重试。')
    throw new Error(problem?.message || 'PDF 服务暂时不可用，请重启本地官网服务后重试。')
  }
  const pages = Number(response.headers.get('X-Resume-Pages'))
  if (response.headers.get('Content-Type')?.split(';')[0] !== 'application/pdf' || ![1, 2].includes(pages)) {
    throw new Error('未收到已核验的简历 PDF，请重启本地官网服务后重试。')
  }
  const file = await response.blob()
  if (await file.slice(0, 5).text() !== '%PDF-') throw new Error('收到的 PDF 文件不完整，请重试。')
  return { file, pages: pages as 1 | 2, height: Number(response.headers.get('X-Resume-Height')) }
}

export function saveResumePdf(file: Blob, title: string) {
  const url = URL.createObjectURL(file)
  const download = document.createElement('a')
  download.href = url
  download.download = ((title || '简历').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\.pdf$/i, '').trim() || '简历').slice(0, 120) + '.pdf'
  document.body.append(download)
  try { download.click() } finally {
    download.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
}
