const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const { handleResumePdf } = require('../server/dist/resumePdf')

let server
let url
before(async () => {
  const app = express()
  app.use(express.json({ limit: '6mb' }))
  app.post('/pdf', handleResumePdf)
  server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener))
  })
  url = 'http://127.0.0.1:' + server.address().port + '/pdf'
})
after(() => new Promise(resolve => server.close(resolve)))

function request(html) {
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ html, title: '合成简历' }) })
}
function resume(rows) {
  const photo = '<img alt="测试照片" style="width:32px;height:32px" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5W7xkAAAAASUVORK5CYII=">'
  const items = Array.from({ length: rows }, (_, i) => '<p style="margin:0;line-height:48px">第 ' + (i + 1) + ' 项产品分析</p>')
  return '<div style="padding:30px;font-family:Microsoft YaHei;font-size:16px"><h1 style="color:#0047ab">合成简历</h1>' +
    photo + items.join('') + '<p>全文结束 END</p></div>'
}

test('rejects external image resources before printing', async () => {
  const response = await request('<div>合成样例<img src="https://example.invalid/resume.png"></div>')
  assert.equal(response.status, 400)
})

for (const [rows, pages] of [[2, 1], [32, 2]]) {
  test('downloads a searchable ' + pages + '-page A4 PDF with embedded photo and final text', async () => {
    const response = await request(resume(rows))
    if (!response.ok) assert.fail(response.status + ' ' + await response.text())
    assert.equal(response.headers.get('x-resume-pages'), String(pages))
    assert.equal(response.headers.get('content-type'), 'application/pdf')
    const { getDocument, OPS } = require('pdfjs-dist/legacy/build/pdf.mjs')
    const reader = getDocument({ data: new Uint8Array(await response.arrayBuffer()) })
    try {
      const pdf = await reader.promise
      assert.equal(pdf.numPages, pages)
      const first = await pdf.getPage(1)
      const last = await pdf.getPage(pages)
      const view = last.getViewport({ scale: 1 })
      assert.ok(Math.abs(view.width - 595.28) < 1 && Math.abs(view.height - 841.89) < 1)
      assert.ok((await first.getOperatorList()).fnArray.some(op => [OPS.paintImageXObject, OPS.paintInlineImageXObject].includes(op)))
      const text = (await last.getTextContent()).items.map(item => item.str).join('').replace(/\s/g, '')
      assert.ok(text.includes('全文结束END'))
    } finally { await reader.destroy() }
  })
}

test('returns measured overflow without PDF bytes', async () => {
  const response = await request(resume(72))
  assert.equal(response.status, 422)
  const error = await response.json()
  assert.equal(error.code, 'PDF_TOO_LONG')
  assert.ok(error.pages > 2)
})
