const { spawn } = require('node:child_process')
const { mkdirSync, openSync, closeSync } = require('node:fs')
const path = require('node:path')

async function healthy() {
  try {
    const response = await fetch('http://127.0.0.1:5191/api/agent/health', { signal: AbortSignal.timeout(1500) })
    const data = await response.json()
    return response.ok && data.service === 'knowvia-agent-learning' && data.version === 1
  } catch { return false }
}
async function main() {
  if (await healthy()) { console.log('Agent learning ready (existing service)'); return }
  const logs = path.resolve(__dirname, '../.local-preview/agent-learning')
  mkdirSync(logs, { recursive: true })
  const out = openSync(path.join(logs, 'service.log'), 'a')
  const err = openSync(path.join(logs, 'service.stderr.log'), 'a')
  const child = spawn(process.execPath, [path.join(__dirname, 'server/dist/server.js')], {
    cwd: __dirname, detached: true, windowsHide: true, stdio: ['ignore', out, err],
  })
  child.on('error', error => { console.error(error.message); process.exitCode = 1 })
  child.unref()
  closeSync(out)
  closeSync(err)
  for (let attempt = 0; attempt < 40; attempt++) {
    if (await healthy()) { console.log('Agent learning ready'); return }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(`Agent learning failed to start. Check ${logs}`)
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
