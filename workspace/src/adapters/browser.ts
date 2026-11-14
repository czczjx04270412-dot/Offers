import { useEffect, useSyncExternalStore } from 'react'
import { bridge, getBrowserConnection, subscribeBrowserConnection } from '@jobs/bridge'

export function useBrowserConnection() {
  const connection = useSyncExternalStore(subscribeBrowserConnection, getBrowserConnection)
  const refresh = () => { void bridge('PING').catch(() => {}) }
  useEffect(() => {
    refresh()
    const ready = (event: MessageEvent) => {
      if (event.source === window && event.origin === location.origin &&
        event.data?.channel === 'knowvia-jobs-ready' && event.data.version === 1) refresh()
    }
    window.addEventListener('message', ready)
    return () => window.removeEventListener('message', ready)
  }, [])
  const status = connection.checking ? '正在连接浏览器助手…'
    : !connection.connected ? '浏览器助手未连接'
      : connection.browserRunning ? '岗位读取已连接' : '助手已连接，待打开 BOSS'
  return { status, checking: connection.checking, refresh }
}
