import { useEffect, useRef, useState } from 'react'
import { CheckOutlined, CopyOutlined } from '@ant-design/icons'

export default function CopyReplyButton({ content, className, onError, onSuccess }: {
  content: string
  className: string
  onError: () => void
  onSuccess?: () => void
}) {
  const [copied, setCopied] = useState(false)
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(resetTimer.current), [])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content)
      onSuccess?.()
      clearTimeout(resetTimer.current)
      setCopied(true)
      resetTimer.current = setTimeout(() => setCopied(false), 2000)
    } catch {
      clearTimeout(resetTimer.current)
      setCopied(false)
      onError()
    }
  }

  return <button className={className} onClick={() => void copy()}
    title={copied ? '已复制' : '复制'} aria-label={copied ? '已复制' : '复制回复'}>
    {copied ? <CheckOutlined aria-hidden="true" /> : <CopyOutlined aria-hidden="true" />}
  </button>
}
