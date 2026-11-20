import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { createLearningApp } from './app'
import { LearningStorage } from './storage'
import type { CareerRoleRule, LoadCareerGuidance } from './career-types'

const moduleRoot = path.resolve(__dirname, '../..')
const local = path.join(moduleRoot, 'server/.local')
mkdirSync(local, { recursive: true })
const secretFile = path.join(local, 'model-secret')
if (!existsSync(secretFile)) writeFileSync(secretFile, randomBytes(48).toString('hex'), { flag: 'wx', mode: 0o600 })
process.env.MODEL_CONFIG_SECRET ||= readFileSync(secretFile, 'utf8').trim()

// Configuration stays in the independent service. Existing local model settings
// can be reused without copying a key into the browser or repository.
function readEnv(file: string): Record<string, string> {
  if (!existsSync(file)) return {}
  const entries = readFileSync(file, 'utf8').split(/\r?\n/).flatMap(line => {
    const match = line.match(/^\s*([A-Z_0-9]+)\s*=\s*(.*?)\s*$/)
    return match ? [[match[1], match[2].replace(/^(['"])(.*)\1$/, '$2')]] : []
  })
  return Object.fromEntries(entries)
}
const resumeConfig = readEnv(path.resolve(moduleRoot, '../ai-resume-optimization/service/server/.env.resume-local'))
const ownConfig = readEnv(path.join(moduleRoot, 'server/.env.agent-local'))
for (const [key, value] of Object.entries(ownConfig)) if (value && !process.env[key]) process.env[key] = value
const provider = process.env.AGENT_AI_PROVIDER || 'Deepseek'
const providerKeys: Record<string, string> = { Deepseek: 'DEEPSEEK_API_KEY', OpenAI: 'OPENAI_API_KEY', Anthropic: 'ANTHROPIC_API_KEY', Qwen: 'DASHSCOPE_API_KEY', Google: 'GOOGLE_API_KEY', Moonshot: 'MOONSHOT_API_KEY', GLM: 'GLM_API_KEY' }
const keyName = providerKeys[provider] || 'DEEPSEEK_API_KEY'
const apiKey = process.env[keyName] || (provider === 'Deepseek' ? resumeConfig.DEEPSEEK_API_KEY : '')
const storage = new LearningStorage(path.join(local, 'learning.sqlite'))
async function readRoleGuidance(input: Record<string, unknown>) {
  const resumePort = Number(resumeConfig.RESUME_LOCAL_PORT || 5190)
  if (!Number.isInteger(resumePort) || resumePort < 1024 || resumePort > 65535) return
  try {
    const response = await fetch(`http://127.0.0.1:${resumePort}/api/resume/role-guidance`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(1800),
      headers: { 'Content-Type': 'application/json', Origin: resumeConfig.RESUME_FRONTEND_ORIGIN || 'http://127.0.0.1:5186' },
      body: JSON.stringify(input),
    })
    if (!response.ok) return
    const data = await response.json()
    if (!Array.isArray(data?.ruleCards)) return
    const ruleCards = data.ruleCards.filter((rule: CareerRoleRule) => rule && /^(?:PM|DEV|OPS)-\d{2}$/.test(rule.id)
      && typeof rule.title === 'string' && typeof rule.content === 'string').slice(0, 50)
      .map((rule: CareerRoleRule) => ({ id: rule.id, title: rule.title.slice(0, 200), content: rule.content.slice(0, 2400) }))
    const guidance = Array.isArray(data.guidance) ? data.guidance.filter((item: unknown) => typeof item === 'string').slice(0, 2) : []
    return { ruleCards, guidance }
  } catch { return undefined }
}
const loadCareerRoleRules = async (jobDescription: string) => (await readRoleGuidance({ jobDescription }))?.ruleCards ?? []
const loadCareerGuidance: LoadCareerGuidance = readRoleGuidance
const app = createLearningApp({ storage, loadCareerRoleRules, loadCareerGuidance, defaultModel: apiKey ? { provider, model: process.env.AGENT_AI_MODEL, apiKey } : undefined })
const port = Number(process.env.AGENT_PORT || 5191)
const server = app.listen(port, '127.0.0.1', () => console.log(`KNOWVIA Agent learning ready at http://127.0.0.1:${port}`))
const stop = () => server.close(() => { storage.close(); process.exit(0) })
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
