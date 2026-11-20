import { spawn } from 'node:child_process'
import { closeSync, constants, copyFileSync, mkdirSync, openSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { loadLocalResumeConfig } from './server/dist/src/local-resume-server.js'

const serviceDirectory = path.dirname(fileURLToPath(import.meta.url))
const serverDirectory = path.join(serviceDirectory, 'server')
const configPath = path.join(serverDirectory, '.env.resume-local')

async function health(port) {
  let response
  try {
    response = await fetch(`http://127.0.0.1:${port}/api/resume/health`, {
      signal: AbortSignal.timeout(2000),
    })
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return null
    throw new Error(`无法检查本地简历服务，请检查 ${port} 端口。`)
  }
  const result = await response.json().catch(() => null)
  if (!response.ok || result?.provider !== 'deepseek'
    || !['ready', 'configuration-required'].includes(result.status)) {
    throw new Error(`${port} 端口未返回简历服务健康状态，请检查占用进程。`)
  }
  return result
}

async function ensureLocalResumeService() {
  try {
    copyFileSync(path.join(serverDirectory, '.env.resume-local.example'), configPath, constants.COPYFILE_EXCL)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  const config = await loadLocalResumeConfig(configPath)
  let status = await health(config.port)
  if (!status) {
    const logs = path.resolve(serviceDirectory, '../../.local-preview/resume-service')
    mkdirSync(logs, { recursive: true })
    const stdout = openSync(path.join(logs, 'stdout.log'), 'a')
    const stderr = openSync(path.join(logs, 'stderr.log'), 'a')
    let child
    try {
      child = spawn(process.execPath, [path.join(serverDirectory, 'dist/src/local-resume-server.js'), configPath], {
        cwd: serverDirectory,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', stdout, stderr],
      })
    } finally {
      closeSync(stdout)
      closeSync(stderr)
    }
    let launchError
    child.once('error', error => { launchError = error })
    child.unref()
    try {
      for (let attempt = 0; attempt < 60; attempt++) {
        if (launchError) throw launchError
        await delay(250)
        status = await health(config.port)
        if (status) break
        if (child.exitCode !== null) break
      }
      if (!status) throw new Error('简历服务启动失败，请查看 .local-preview/resume-service/stderr.log。')
    } catch (error) {
      child.kill()
      throw error
    }
  }
  console.log(`本地简历服务已连接，端口 ${config.port}，状态 ${status.status}。`)
  if (status.status === 'configuration-required') console.log(`请在 ${configPath} 填写 DEEPSEEK_API_KEY。`)
}

ensureLocalResumeService().catch(error => {
  console.error(error.code === 'ENOENT'
    ? `请先配置 ${configPath}，可参考同目录 .env.resume-local.example。`
    : error.message)
  process.exitCode = 1
})
