import type React from 'react'
import type { BytemdPlugin } from 'bytemd'
import { Viewer } from '@bytemd/react'
import { markdownPlugins } from '@resume/utils/markdown'
import { normalizeResumeMarkdown } from '@resume/lib/resume-markdown'
import '@resume/components/templates/shared/MarkdownContent.less'

interface Props {
  content: string
  plugins?: BytemdPlugin[]
}

const MarkdownContent: React.FC<Props> = ({ content, plugins }) => {
  if (!content) return null
  return (
    <div className="resume-markdown">
      <Viewer value={normalizeResumeMarkdown(content)} plugins={plugins ? [...markdownPlugins, ...plugins] : markdownPlugins} />
    </div>
  )
}

export default MarkdownContent
