import { expect, test } from '@playwright/test'

for (const [system, jobUrl] of [
  ['feishu', 'https://synthetic.jobs.feishu.cn/campus/position/7700813619571362098/detail'],
  ['beisen', 'https://synthetic.zhiye.com/intern/detail?jobAdId=a2c5c700-1007-4b73-bc09-f350490d2d40'],
] as const) {
  test(`${system} 旧助手提示更新，确认新版能力后使用相同简历入口启动`, async ({ page }) => {
    await page.goto('/applications')
    const result = await page.evaluate(async jobUrl => {
      const profiles = await import('/@fs/D:/knownai/ai-job-application/consumer/src/autofillProfiles.ts')
      const client = await import('/@fs/D:/knownai/ai-job-application/consumer/src/autofillClient.ts')
      const profile = { name: '合成姓名', phone: '13800138000', email: 'synthetic@example.test', age: '', birthDate: '', education: [] }
      profiles.registerAutofillProfiles({
        choices: () => ({ ownerId: 'synthetic-owner', activeId: 'synthetic-resume', resumes: [{ id: 'synthetic-resume', title: '合成模板', revision: 'same-revision' }] }),
        read: () => ({ ownerId: 'synthetic-owner', revision: 'same-revision', profile }),
        subscribe: () => () => {},
      })
      let updated = false
      const commands: string[] = []
      const listener = (event: MessageEvent) => {
        const request = event.data
        if (request?.channel !== 'knowvia-jobs-request') return
        commands.push(request.command)
        const data = request.command === 'PING'
          ? { official_autofill: true, ...(updated ? { official_autofill_systems: ['moka', 'feishu', 'beisen'] } : {}) }
          : { taskId: request.payload.operationId, state: 'finished', jobs: [] }
        window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: request.id, ok: true, data }, location.origin)
      }
      window.addEventListener('message', listener)
      const jobs = [{ jobId: 'synthetic-job', title: '合成实习', company: '合成公司', jobUrl }]
      try {
        let message = ''
        try { await client.startOfficialAutofill(crypto.randomUUID(), jobs) }
        catch (error) { message = error instanceof Error ? error.message : '' }
        const oldCommands = [...commands]
        updated = true
        const started = await client.startOfficialAutofill(crypto.randomUUID(), jobs)
        return { message, oldCommands, commands, state: started.state }
      } finally { window.removeEventListener('message', listener) }
    }, jobUrl)
    expect(result.message).toContain('重新加载')
    expect(result.oldCommands).toEqual(['PING'])
    expect(result.commands).toEqual(['PING', 'PING', 'AUTOFILL_START'])
    expect(result.state).toBe('finished')
  })
}
