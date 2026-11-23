import { useEffect, useRef, useState } from 'react'
import type { PDFDocumentLoadingTask, RenderTask } from 'pdfjs-dist'
import styles from './index.module.less'

export default function ResumePdfPreview({ file, pages }: { file: Blob; pages: 1 | 2 }) {
  const canvases = useRef<(HTMLCanvasElement | null)[]>([])
  const [renderedPages, setRenderedPages] = useState(0)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let disposed = false
    let documentTask: PDFDocumentLoadingTask | undefined
    let renderTask: RenderTask | undefined

    async function renderPages() {
      const [pdfjs, worker, data] = await Promise.all([
        import('pdfjs-dist'),
        import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
        file.arrayBuffer(),
      ])
      if (disposed) return
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default
      documentTask = pdfjs.getDocument({ data })
      const pdf = await documentTask.promise
      for (let pageNumber = 1; pageNumber <= pages; pageNumber++) {
        const page = await pdf.getPage(pageNumber)
        const canvas = canvases.current[pageNumber - 1]
        if (disposed || !canvas) return
        const viewport = page.getViewport({ scale: 1.5 })
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        renderTask = page.render({ canvas, viewport })
        await renderTask.promise
        if (disposed) return
        setRenderedPages(pageNumber)
      }
    }

    void renderPages().catch(() => { if (!disposed) setFailed(true) })
    return () => {
      disposed = true
      renderTask?.cancel()
      void documentTask?.destroy().catch(() => undefined)
    }
  }, [file, pages])

  return <div className={styles.pdfPreview}>
    {failed ? <p role="alert">暂时无法显示完整预览，可以下载 PDF 查看。</p>
      : renderedPages < pages && <p role="status">正在加载 PDF 预览…</p>}
    {Array.from({ length: pages }, (_, index) => (
      <canvas key={index} ref={canvas => { canvases.current[index] = canvas }}
        className={styles.pdfPage} role="img" aria-label={`第 ${index + 1} 页，共 ${pages} 页`} hidden={index >= renderedPages} />
    ))}
  </div>
}
