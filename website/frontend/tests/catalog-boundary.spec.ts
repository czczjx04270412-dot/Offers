import { expect, test } from '@playwright/test'
import path from 'node:path'
import { existsSync, realpathSync } from 'node:fs'

test('开发服务器拒绝后端目录和依赖链接的源码访问，官网客户端仍可加载', async ({ request }) => {
  const root = path.resolve(import.meta.dirname, '../../..').replaceAll('\\', '/')
  const roots = [`${root}/ai-job-application/catalog`, `${root}/node_modules/@knowvia/job-catalog`]
  if (process.platform === 'win32') {
    const shortRoot = `${root}/node_modules/@knowvia/JOB-CA~1`
    // Only exercise the actual host alias after proving it names this package.
    if (existsSync(shortRoot)) {
      expect(realpathSync.native(shortRoot)).toBe(realpathSync.native(roots[0]))
      roots.push(shortRoot)
    } else test.info().annotations.push({ type: 'coverage', description: 'Windows 8.3 alias not present on this filesystem' })
  }
  for (const backendRoot of roots) {
    for (const suffix of ['', '?raw', '?url', '?import']) {
      const response = await request.get(`/@fs/${backendRoot}/src/storage/client.ts${suffix}`)
      expect(response.status(), `${backendRoot}${suffix}`).toBe(403)
      const moduleResponse = await request.get(`/@id//@fs/${backendRoot}/src/storage/client.ts${suffix}`)
      expect(moduleResponse.status(), `module id: ${backendRoot}${suffix}`).toBe(403)
    }
  }
  const encoded = await request.get(`/@fs/${root}/node_modules/%40knowvia/job-catalog/src/storage/client.ts?raw`)
  expect(encoded.status()).toBe(403)
  for (const backendRoot of roots) {
    expect((await request.get(`/@fs/${backendRoot}/src/storage/client.ts.map`)).status()).toBe(403)
    expect((await request.get(`/@fs/${backendRoot}/src/does-not-exist.ts?raw`)).status()).toBe(403)
  }
  const packageModule = await request.get('/@id/@knowvia/job-catalog/src/storage/client.ts?raw')
  expect(packageModule.status()).toBe(403)
  const client = await request.get(`/@fs/${root}/ai-job-application/consumer/src/catalogClient.ts`)
  expect(client.status()).toBe(200)
})
