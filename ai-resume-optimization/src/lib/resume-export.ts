export async function printResume(element: HTMLDivElement, title: string): Promise<void> {
  const frame = document.createElement('iframe')
  frame.title = '简历 PDF 导出'
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:794px;height:1123px;border:0'
  document.body.append(frame)
  const target = frame.contentDocument
  const printWindow = frame.contentWindow
  if (!target || !printWindow) { frame.remove(); throw new Error('打印窗口无法打开，请重试。') }
  const base = target.createElement('base')
  base.href = window.location.href
  target.head.append(base)
  for (const style of document.querySelectorAll('style, link[rel="stylesheet"]')) target.head.append(style.cloneNode(true))
  target.title = title
  const printStyle = target.createElement('style')
  printStyle.textContent = '@page{size:A4;margin:0}html,body{margin:0!important;padding:0!important;background:white!important}body{-webkit-print-color-adjust:exact;print-color-adjust:exact}body>div{width:794px!important;min-height:1123px!important;box-sizing:border-box!important;transform:none!important;box-shadow:none!important;border-radius:0!important;overflow:visible!important}a{color:inherit;text-decoration:none}h1,h2,h3,h4{break-after:avoid}'
  target.head.append(printStyle)
  target.body.append(element.cloneNode(true))
  try {
    await target.fonts.ready
    await Promise.all(Array.from(target.images, image => image.complete ? Promise.resolve() : new Promise<void>(resolve => {
      image.onload = () => resolve()
      image.onerror = () => resolve()
    })))
    printWindow.addEventListener('afterprint', () => frame.remove(), { once: true })
    printWindow.focus()
    printWindow.print()
  } catch (error) {
    frame.remove()
    throw error
  }
}
