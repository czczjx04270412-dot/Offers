import type { Request, Response } from 'express'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { load } from 'cheerio'
import { chromium, type Browser } from 'playwright-core'
import type { PDFDocumentLoadingTask } from 'pdfjs-dist/types/src/display/api'

const tags = new Set(('div span main article section header footer aside h1 h2 h3 h4 h5 h6 p br hr ul ol li dl dt dd ' +
  'table caption thead tbody tfoot tr td th colgroup col blockquote pre code b strong i em s del u small sub sup kbd a img mark').split(' '))
const properties = new Set((
  'display box-sizing font-family font-weight font-size font-style line-height letter-spacing text-align text-transform ' +
  'text-decoration-line color background-color border border-radius border-collapse border-width border-style border-color ' +
  'border-top border-right border-bottom border-left margin margin-top margin-right margin-bottom margin-left ' +
  'padding padding-top padding-right padding-bottom padding-left white-space vertical-align list-style-type table-layout ' +
  'object-fit width max-width min-width height position inset left right top bottom flex flex-wrap flex-direction ' +
  'flex-flow flex-grow flex-shrink flex-basis align-items justify-content gap row-gap column-gap grid-template-columns opacity overflow'
).split(' '))
const functions = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'color', 'color-mix', 'oklch', 'oklab', 'lab', 'lch', 'repeat', 'minmax'])
class PdfProblem extends Error {
  constructor(readonly status: number, message: string, readonly pages?: number) { super(message) }
}
function invalid(): never { throw new PdfProblem(400, '简历排版数据无效，请刷新编辑器后重试。') }

function validateStyles(style: string) {
  if (style.length > 3600) invalid()
  for (const declaration of style.split(';')) {
    if (!declaration.trim()) continue
    const index = declaration.indexOf(':')
    const property = declaration.slice(0, index).trim()
    const value = declaration.slice(index + 1).trim()
    if (!properties.has(property) || value.length > 300 || !/^[\p{L}\p{N}\s#%.,'"() /+-]+$/u.test(value)) invalid()
    for (const match of value.matchAll(/([a-z-]+)\s*\(/gi)) if (!functions.has(match[1].toLowerCase())) invalid()
    if (property === 'position' && !['static', 'absolute', 'relative'].includes(value)) invalid()
    if (/(?:[0-9.])e[+-]?\d/i.test(value) || /repeat\(\s*\d{3,}/i.test(value)) invalid()
    if (/(?:px|em|pt|%)/.test(value)) {
      for (const match of value.matchAll(/(-?[\d.]+)(?:px|em|pt|%)/g)) {
        if (Math.abs(Number(match[1])) > 4000) invalid()
      }
    }
  }
}

function printDocument(body: unknown): string {
  const { html, title } = (body || {}) as { html?: unknown, title?: unknown }
  if (typeof html !== 'string' || !html || Buffer.byteLength(html) > 5_900_000 ||
      (title !== undefined && typeof title !== 'string')) invalid()
  const $ = load(html, {}, false)
  const elements = $('*')
  if (elements.length > 5000 || $.root().children().length !== 1 || !$.root().text().trim()) invalid()
  let imageCount = 0
  for (const element of elements) {
    if (element.type !== 'tag') invalid()
    if (!tags.has(element.name) || $(element).parents().length > 60) invalid()
    for (const [key, value] of Object.entries(element.attribs)) {
      if (key === 'style') validateStyles(value)
      else if (key === 'src' && element.name === 'img') {
        if (++imageCount > 30 || !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(value)) invalid()
        const header = Buffer.from(value.slice(22, 66), 'base64')
        if (header.length < 24 || header.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
          header.toString('ascii', 12, 16) !== 'IHDR' || header.readUInt32BE(16) > 1200 || header.readUInt32BE(20) > 1200) invalid()
      } else if (key === 'alt' && element.name === 'img') continue
      else if (key === 'href' && element.name === 'a' && /^(https?:\/\/|mailto:|tel:)/i.test(value)) continue
      else if (!(['rowspan', 'colspan', 'start'].includes(key) && /^\d{1,3}$/.test(value))) invalid()
    }
  }
  const escapedTitle = (title || '简历').slice(0, 200).replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[char]!))
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'">' +
    '<title>' + escapedTitle + '</title><style>@page{size:A4 portrait;margin:0}' +
    'html,body{margin:0;padding:0;width:210mm;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
    'body>*{width:100%!important;min-height:0!important;box-sizing:border-box!important;box-decoration-break:clone}' +
    '*{overflow-wrap:anywhere}img{max-width:100%;break-inside:avoid}h1,h2,h3,h4,h5,h6{break-after:avoid}' +
    'p,li{orphans:2;widows:2}tr{break-inside:avoid}pre{white-space:pre-wrap}</style></head><body>' +
    $.root().html() + '</body></html>'
}

function browserExecutable() {
  const windows = [process.env['PROGRAMFILES(X86)'], process.env.PROGRAMFILES, process.env.LOCALAPPDATA]
    .filter((root): root is string => Boolean(root))
    .flatMap(root => [join(root, 'Microsoft/Edge/Application/msedge.exe'), join(root, 'Google/Chrome/Application/chrome.exe')])
  const candidates = process.platform === 'win32' ? windows : [
    '/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ]
  return [...candidates, chromium.executablePath()].find(existsSync)
}

function searchableCharacters(text: string) {
  return text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]/gu) || []
}

async function verifyPdf(bytes: Buffer, source: string) {
  // Load PDF.js only on export. The service runs on Node 24, which supports
  // require(ESM); CommonJS TS output retains access to the bundled PDF.js worker.
  const { getDocument } = require('pdfjs-dist/legacy/build/pdf.mjs') as typeof import('pdfjs-dist')
  const task: PDFDocumentLoadingTask = getDocument({ data: Uint8Array.from(bytes), useSystemFonts: false })
  try {
    const pdf = await task.promise
    if (pdf.numPages > 2) throw new PdfProblem(422, '当前排版超过两页，请精简后重试。', pdf.numPages)
    const counts = new Map<string, number>()
    for (let index = 1; index <= pdf.numPages; index++) {
      const page = await pdf.getPage(index)
      const view = page.getViewport({ scale: 1 })
      if (Math.abs(view.width - 595.28) > 1 || Math.abs(view.height - 841.89) > 1) {
        throw new PdfProblem(422, 'PDF 纸张尺寸异常，请重新导出。')
      }
      const content = await page.getTextContent()
      const text = content.items.map(item => 'str' in item ? item.str : '').join('')
      for (const char of searchableCharacters(text)) counts.set(char, (counts.get(char) || 0) + 1)
    }
    if (!counts.size) throw new PdfProblem(422, 'PDF 未包含可搜索文字，请检查简历正文。')
    // Compare character inventory because independent columns can be emitted in a
    // different reading order. This also detects a missing final block on page two.
    for (const char of searchableCharacters(source)) {
      const remaining = counts.get(char) || 0
      if (!remaining) throw new PdfProblem(422, 'PDF 正文未完整排入，请调整表格、字体或分栏后重试。')
      counts.set(char, remaining - 1)
    }
    return pdf.numPages
  } finally { await task.destroy() }
}

let active = 0
export async function handleResumePdf(req: Request, res: Response) {
  if (active >= 2) { res.status(429).json({ message: '正在生成其他 PDF，请稍后重试。' }); return }
  let browser: Browser | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let result: { bytes: Buffer, pages: number, height: number } | PdfProblem
  const close = () => { void browser?.close().catch(() => undefined) }
  active++
  try {
    const html = printDocument(req.body)
    const executablePath = browserExecutable()
    if (!executablePath) throw new PdfProblem(503, '缺少 PDF 排版引擎，请安装 Microsoft Edge、Chrome 或 Playwright Chromium 后重试。')
    const env = Object.fromEntries(['PATH', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'HOME', 'USERPROFILE',
      'PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA', 'APPDATA', 'LANG', 'LC_ALL', 'TMPDIR', 'XDG_RUNTIME_DIR']
      .flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
    browser = await chromium.launch({ executablePath, env, chromiumSandbox: true, headless: true, timeout: 12_000 })
      .catch(() => { throw new PdfProblem(503, '本地浏览器启动失败，请确认 Edge 或 Chrome 可以正常打开后重试。') })
    if (res.destroyed) return
    res.once('close', close)
    timer = setTimeout(close, 18_000)
    const context = await browser.newContext({ javaScriptEnabled: false, offline: true, serviceWorkers: 'block', viewport: { width: 794, height: 1123 } })
    await context.route('**/*', route => route.abort())
    const page = await context.newPage()
    await page.emulateMedia({ media: 'print', colorScheme: 'light' })
    await page.setContent(html, { waitUntil: 'load', timeout: 8000 })
    const layout = await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all(Array.from(document.images, image => image.decode()))
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      const range = document.createRange()
      let overhang = false
      while (!overhang && walker.nextNode()) {
        if (!walker.currentNode.textContent?.trim()) continue
        range.selectNodeContents(walker.currentNode)
        overhang = Array.from(range.getClientRects()).some(rect => rect.left < -1 || rect.right > 795)
      }
      return { text: document.body.innerText, overhang, width: document.documentElement.scrollWidth, height: document.body.scrollHeight }
    })
    if (layout.overhang || layout.width > 795) throw new PdfProblem(422, '简历中有内容超出 A4 宽度，请检查图片、联系信息或表格后重试。')
    if (layout.height > 75_000) throw new PdfProblem(413, '简历篇幅过长，请缩短正文或移除过大的空白区后重试。')
    const bytes = await page.pdf({ format: 'A4', preferCSSPageSize: true, printBackground: true, scale: 1 })
    const pages = await verifyPdf(bytes, layout.text)
    result = { bytes, pages, height: layout.height }
  } catch (error) {
    result = error instanceof PdfProblem ? error : new PdfProblem(503, 'PDF 未能完成排版校验，请检查图片和本地浏览器后重试。')
  } finally {
    clearTimeout(timer)
    res.off('close', close)
    await browser?.close().catch(() => undefined)
    active--
  }
  if (res.destroyed) return
  if (result instanceof PdfProblem) {
    res.status(result.status).json({ message: result.message, ...(result.pages ? { code: 'PDF_TOO_LONG', pages: result.pages } : {}) })
    return
  }
  res.set('X-Resume-Pages', String(result.pages)).set('X-Resume-Height', String(result.height)).set('Content-Disposition', 'attachment; filename="resume.pdf"').type('application/pdf').send(result.bytes)
}
