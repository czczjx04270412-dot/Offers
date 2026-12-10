import { expect, type Page } from '@playwright/test'

export async function expectReaderLog(page: Page, expected: Record<string, unknown>, timeout = 10_000, platform = 'boss') {
  await expect.poll(() => page.evaluate(({ platform, event }) => {
    const entries = JSON.parse(localStorage.getItem('knowvia-job-reader-log') || '[]') as { platform: string; event: string }[]
    return entries.findLast(entry => entry.platform === platform && entry.event === event)
  }, { platform, event: expected.event || 'read_finished' }), { timeout }).toMatchObject(expected)
}

export function expectCompletedDetails(page: Page, count: number, timeout?: number, platform?: string) {
  return expectReaderLog(page, { details: { complete: count, partial: 0, error: 0, unread: 0 } }, timeout, platform)
}
