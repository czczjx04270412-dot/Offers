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
      let version = 'legacy'
      const commands: string[] = []
      let agentEnabled = false
      let backgroundAgent = false
      const listener = (event: MessageEvent) => {
        const request = event.data
        if (request?.channel !== 'knowvia-jobs-request' || request.command === 'AUTOFILL_APPLIED') return
        commands.push(request.command)
        if (request.command === 'AUTOFILL_START') {
          agentEnabled = request.payload.agentEnabled === true
          backgroundAgent = request.payload.backgroundAgent === true
        }
        const data = request.command === 'PING'
          ? { official_autofill: true, ...(version !== 'legacy' && { official_agent_session: true,
            official_agent_navigation: version !== '0.13.42', official_background_agent: version === 'background',
            official_autofill_systems: ['moka', 'feishu', 'beisen'] }) }
          : { taskId: request.payload.operationId, version: 1, state: 'finished', jobs: [] }
        window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: request.id, ok: true, data }, location.origin)
      }
      window.addEventListener('message', listener)
      const jobs = [{ jobId: 'synthetic-job', title: '合成实习', company: '合成公司', jobUrl }]
      try {
        let message = ''
        try { await client.startOfficialAutofill(crypto.randomUUID(), crypto.randomUUID(), jobs, "synthetic-resume") }
        catch (error) { message = error instanceof Error ? error.message : '' }
        const oldCommands = [...commands]
        version = '0.13.42'
        let navigationMessage = ''
        try { await client.startOfficialAutofill(crypto.randomUUID(), crypto.randomUUID(), jobs, "synthetic-resume") }
        catch (error) { navigationMessage = error instanceof Error ? error.message : '' }
        version = '0.13.43'
        let backgroundMessage = ''
        try { await client.startOfficialAutofill(crypto.randomUUID(), crypto.randomUUID(), jobs, "synthetic-resume") }
        catch (error) { backgroundMessage = error instanceof Error ? error.message : '' }
        version = 'background'
        const started = await client.startOfficialAutofill(crypto.randomUUID(), crypto.randomUUID(), jobs, "synthetic-resume")
        return { message, navigationMessage, backgroundMessage, oldCommands, commands, agentEnabled, backgroundAgent, state: started.state }
      } finally { window.removeEventListener('message', listener) }
    }, jobUrl)
    expect(result.message).toContain('重新加载')
    expect(result.navigationMessage).toContain('0.13.43')
    expect(result.oldCommands).toEqual(['PING'])
    expect(result.backgroundMessage).toContain('后台投递任务')
    expect(result.commands).toEqual(['PING', 'PING', 'PING', 'PING', 'AUTOFILL_START'])
    expect(result.agentEnabled).toBe(true)
    expect(result.backgroundAgent).toBe(true)
    expect(result.state).toBe('finished')
  })
}
