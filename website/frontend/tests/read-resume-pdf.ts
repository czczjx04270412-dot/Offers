import type { Download } from '@playwright/test'
import { readFile } from 'node:fs/promises'

export async function readResumePdf(download: Download) {
  const file = await download.path()
  if (!file) throw new Error('PDF download did not complete')
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const loading = getDocument({ data: new Uint8Array(await readFile(file)) })
  const pdf = await loading.promise
  try {
    const pages = []
    for (let n = 1; n <= pdf.numPages; n++) {
      const content = await (await pdf.getPage(n)).getTextContent()
      pages.push(content.items.map(item => 'str' in item ? item.str : '').join(''))
    }
    return { pages: pdf.numPages, text: pages.join('\n').replace(/\s+/g, '') }
  } finally { await loading.destroy() }
}
