import { expect, test } from '@playwright/test'

test('官网路由识别同批表单、邮箱和人工投递入口', async ({ page }) => {
  await page.goto('/applications')
  const routes = await page.evaluate(async () => {
    const { resolveApplicationRoute } = await import('/@fs/D:/knownai/ai-job-application/consumer/src/applicationRoutes.ts')
    return [
      'https://synthetic.jobs.feishu.cn/intern/position/7700813619571362098/detail',
      'https://acornaware.com/jobs/agentic-product-intern/',
      'https://acornaware.com/jobs/agentic-product-intern/?differentJob=1',
      'https://www.onetokencareers.com/job.html?id=agent-intern',
      'javascript:alert(1)',
    ].map(resolveApplicationRoute)
  })
  expect(routes[0]).toEqual(expect.objectContaining({ method: 'form', system: 'feishu' }))
  expect(routes[1]).toEqual(expect.objectContaining({ method: 'email', recipient: 'hi@acornaware.com' }))
  expect(routes[2]).toEqual(expect.objectContaining({ method: 'manual' }))
  expect(routes[3]).toEqual(expect.objectContaining({
    method: 'manual', href: 'https://vcn87topi3ol.feishu.cn/share/base/form/shrcns2qI4hF1CILMqRZ9rbpjZb',
  }))
  expect(routes[4]).not.toHaveProperty('href')
})

test('人工投递单独返回官方入口，无需简历或浏览器扩展', async ({ page }) => {
  await page.goto('/applications')
  const result = await page.evaluate(async () => {
    const { requestJobAction } = await import('/@fs/D:/knownai/ai-job-application/consumer/src/jobActions.ts')
    return requestJobAction({
      version: 1,
      action: 'apply',
      operationId: crypto.randomUUID(),
      selection: { type: 'selected_jobs', jobs: [{
        source: 'catalog', jobId: 'synthetic-manual-job', company: '合成企业',
        title: '合成岗位', jobUrl: 'https://example.test/careers/role',
      }] },
    })
  })
  expect(result).toEqual(expect.objectContaining({
    status: 'manual_ready',
    manualJobs: [expect.objectContaining({ href: 'https://example.test/careers/role' })],
  }))
})

