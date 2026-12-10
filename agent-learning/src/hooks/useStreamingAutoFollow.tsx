// hook 作用：给聊天流式回复提供“自动贴底 + 用户可打断”的滚动控制
import { useCallback, useEffect, useRef, useState } from "react"
import type { RefObject, WheelEvent } from "react"

export interface UseStreamingAutoFollowOptions {
  /** 生成的开始和结束也会改变消息区高度 */
  isStreaming: boolean
  /** 用来触发重新贴底的依赖 key，通常传消息长度、最后一条消息 id 或内容版本号 */
  depKey: string | number
  /** 距离底部多少像素内算“仍在底部”，给滚轮/触控板留一点误差空间 */
  bottomThreshold?: number
}

export interface UseStreamingAutoFollowReturn {
  /** 绑定到可滚动聊天容器上 */
  containerRef: RefObject<HTMLDivElement | null>
  /** 预留的底部锚点 ref，调用方如需 scrollIntoView 可以复用 */
  endRef: RefObject<HTMLDivElement | null>
  /** 当前是否处于自动跟随底部模式 */
  autoFollow: boolean
  /** 用户上滑打断自动跟随后，用于控制“回到底部”按钮展示 */
  showJumpToBottom: boolean
  /** 绑定到滚动容器的 onScroll，用来判断用户是否主动离开底部 */
  onUserScroll: () => void
  /** 在浏览器应用滚轮位移之前暂停跟随 */
  onUserWheel: (event: WheelEvent<HTMLDivElement>) => void
  /** 用户点击“回到底部”时调用：回到底部并重新锁定自动跟随 */
  scrollToBottomAndLock: () => void
}

// 判断滚动条是否已经接近底部。使用阈值而不是严格等于，避免小数像素和惯性滚动导致误判。
const isNearBottom = (el: HTMLElement, threshold = 24): boolean => {
  return Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) <= threshold
}

export const useStreamingAutoFollow = ({
  isStreaming,
  depKey,
  bottomThreshold = 24,
}: UseStreamingAutoFollowOptions): UseStreamingAutoFollowReturn => {
  const containerRef = useRef<HTMLDivElement>(null)
  const endRef = useRef<HTMLDivElement>(null)

  const rafIdRef = useRef<number | null>(null)
  const lastScrollTop = useRef<number | null>(null)
  const autoFollowRef = useRef(true)
  const [autoFollow, setAutoFollow] = useState(true)

  // 同步更新 ref 和 state：ref 保证回调拿到最新值，state 保证按钮等 UI 响应变化。
  const updateAutoFollow = useCallback((next: boolean) => {
    if (autoFollowRef.current === next) return
    autoFollowRef.current = next
    setAutoFollow(next)
  }, [])

  const onUserScroll = useCallback(() => {
    const el = containerRef.current
    if (!el) return
    const top = el.scrollTop
    const previousTop = lastScrollTop.current
    // A scroll event for our own write can arrive alongside new stream content.
    if (top === previousTop) return
    lastScrollTop.current = top
    updateAutoFollow(isNearBottom(el, bottomThreshold) && (previousTop === null || top >= previousTop))
  }, [bottomThreshold, updateAutoFollow])

  const onUserWheel = useCallback((event: WheelEvent<HTMLDivElement>) => {
    if (!event.ctrlKey && event.deltaY < -Math.abs(event.deltaX) && event.currentTarget.scrollTop > 0) {
      updateAutoFollow(false)
    }
  }, [updateAutoFollow])

  const scheduleScrollToBottom = useCallback(() => {
    if (!autoFollowRef.current || rafIdRef.current !== null) return
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null
      const el = containerRef.current
      if (!el || !autoFollowRef.current) return
      // Touch and keyboard scroll may move before the browser delivers their scroll event.
      const previousTop = lastScrollTop.current
      if (previousTop !== null && el.scrollTop < previousTop && !isNearBottom(el, 1)) {
        onUserScroll()
        return
      }
      el.scrollTo({ top: el.scrollHeight, behavior: "instant" })
      lastScrollTop.current = el.scrollTop
    })
  }, [onUserScroll])

  // 手动回到底部后，重新进入自动跟随模式。
  const scrollToBottomAndLock = useCallback(() => {
    lastScrollTop.current = containerRef.current?.scrollTop ?? null
    updateAutoFollow(true)
    scheduleScrollToBottom()
  }, [scheduleScrollToBottom, updateAutoFollow])

  // Loading history, streaming, and replacing the live reply with the saved reply
  // all obey the same decision about whether to follow.
  useEffect(() => {
    scheduleScrollToBottom()
  }, [depKey, isStreaming, scheduleScrollToBottom])

  // 容器尺寸变化也可能改变底部位置，例如图片加载、代码块展开或窗口尺寸变化。
  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const resizeObserver = new ResizeObserver(scheduleScrollToBottom)

    resizeObserver.observe(el)

    return () => {
      resizeObserver.disconnect()
    }
  }, [scheduleScrollToBottom])

  // 卸载时清理尚未执行的 raf，避免组件卸载后继续访问旧 DOM。
  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current)
        rafIdRef.current = null
      }
    }
  }, [])

  return {
    containerRef,
    endRef,
    autoFollow,
    showJumpToBottom: !autoFollow,
    onUserScroll,
    onUserWheel,
    scrollToBottomAndLock,
  }
}
