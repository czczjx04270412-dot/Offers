import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import ResumePaper from '@resume/components/PreviewPanel/ResumePaper'
import type { ResumeData } from '@resume/types/resume'
import type { ResumeLayout } from './resume-layout.mjs'
import { requestResumePdf, ResumePdfOverflowError, saveResumePdf } from './resume-export'

async function withResumePaper<T>(resume: ResumeData, operation: (paper: HTMLDivElement) => Promise<T>) {
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-20000px;top:0;width:794px;pointer-events:none'
  host.setAttribute('aria-hidden', 'true')
  host.inert = true
  document.body.append(host)
  const root = createRoot(host)
  try {
    flushSync(() => root.render(<ResumePaper resume={resume} forPrint />))
    return await operation(host.firstElementChild as HTMLDivElement)
  } finally {
    root.unmount()
    host.remove()
  }
}

/** Preflight at the selected A4 layout. The exact same printer checks the accepted draft. */
export async function measureResumeLayout(resume: ResumeData, signal?: AbortSignal): Promise<ResumeLayout> {
  const { pages, height } = await withResumePaper(resume, paper => requestResumePdf(paper, resume.title || '简历', signal))
  // Only a conservative planning allowance. Line wrapping and page breaks still require a print check.
  const extraChars = height > 0 ? Math.max(0, Math.min(180, Math.floor((2245 - height - 96) * 2))) : 0
  return { pages, extraChars }
}

export async function prepareResumePdf(resume: ResumeData, signal?: AbortSignal) {
  const title = resume.title || '简历'
  try {
    const { file, pages } = await withResumePaper(resume, paper => requestResumePdf(paper, title, signal))
    return { file, pages, title }
  } catch (error) {
    if (!(error instanceof ResumePdfOverflowError)) throw error
    throw new Error(`当前版式需要 ${error.pages} 页。请在编辑器调整版式或缩短正文，再导出两页以内的 PDF。`)
  }
}

export async function downloadResumePdf(resume: ResumeData) {
  const { file, title } = await prepareResumePdf(resume)
  saveResumePdf(file, title)
}
