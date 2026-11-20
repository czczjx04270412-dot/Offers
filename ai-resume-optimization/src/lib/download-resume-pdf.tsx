import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import ResumePaper from '@resume/components/PreviewPanel/ResumePaper'
import type { ResumeData } from '@resume/types/resume'
import { compactResume } from './resume-selection.mjs'
import { printResume, ResumePdfOverflowError } from './resume-export'

/** Render every candidate in the selected template. Only the PDF renderer decides what fits. */
export async function downloadResumePdf(resume: ResumeData, jobDescription = '', evidence: readonly string[] = [],
  delivery?: { select: (budget: number) => ResumeData; save: (budget: number | undefined) => Promise<void> }) {
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-20000px;top:0;width:794px;pointer-events:none'
  host.setAttribute('aria-hidden', 'true')
  host.inert = true
  document.body.append(host)
  const root = createRoot(host)
  let previousMarkup = ''
  try {
    for (const budget of [undefined, 2400, 1800, 1300, 900]) {
      const candidate = budget === undefined ? resume : delivery?.select(budget) ?? compactResume(resume, { jobDescription, evidence, budget })
      flushSync(() => root.render(<ResumePaper resume={candidate} />))
      const paper = host.firstElementChild as HTMLDivElement
      if (paper.innerHTML === previousMarkup) continue
      previousMarkup = paper.innerHTML
      try {
        await printResume(paper, resume.title || '简历', delivery ? () => delivery.save(budget) : undefined)
        return { compacted: budget !== undefined }
      } catch (error) {
        if (!(error instanceof ResumePdfOverflowError)) throw error
      }
    }
    throw new Error('保留基本信息和完整经历后，简历仍超过两页。请在编辑器中精简次要经历或选择更紧凑的模板，再导出。')
  } finally {
    root.unmount()
    host.remove()
  }
}
