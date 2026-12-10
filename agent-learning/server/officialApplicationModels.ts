import type { z } from 'zod'
import { chatModelSelection, ModelSettingsError, type createModelSettings, type MainModel } from './modelSettings'
import type { LearningStorage } from './storage'

type ModelSettings = ReturnType<typeof createModelSettings>
type Selection = z.infer<typeof chatModelSelection>
type Resolved = { config: MainModel; revision: string }
type ModelCall = { jobId: string; version: number; kind: 'decision' | 'fields'; requestId: string }
export type ResolveApplicationCall = (owner: string, sessionId: string, call: ModelCall) => Promise<Resolved & { recordInvocation: () => void }>

function binding(storage: LearningStorage, owner: string, sessionId: string): Selection | undefined {
  const row = storage.db.prepare('SELECT model_selection FROM official_application_sessions WHERE owner=? AND session_id=?')
    .get(owner, sessionId) as { model_selection: string | null } | undefined
  if (!row) throw new ModelSettingsError(404, '找不到此投递会话。')
  return row.model_selection ? chatModelSelection.parse(JSON.parse(row.model_selection)) : undefined
}

async function resolve(settings: ModelSettings, owner: string, selection?: Selection): Promise<Resolved> {
  if (!selection) throw new ModelSettingsError(409, '请打开此投递会话并选择用于官网投递的模型。')
  const config = await settings.resolveChatSelection(owner, selection)
  return { config, revision: selection.revision }
}

export function resolveOfficialApplicationModel(storage: LearningStorage, settings: ModelSettings, owner: string, sessionId: string) {
  return resolve(settings, owner, binding(storage, owner, sessionId))
}

export function createOfficialApplicationModels(storage: LearningStorage, settings: ModelSettings) {
  const db = storage.db
  if (!db.prepare('PRAGMA table_info(official_application_sessions)').all().some(column => column.name === 'model_selection'))
    db.exec('ALTER TABLE official_application_sessions ADD COLUMN model_selection TEXT')
  db.exec(`CREATE TABLE IF NOT EXISTS official_application_model_calls (
    session_id TEXT NOT NULL REFERENCES official_application_sessions(session_id) ON DELETE CASCADE,
    job_id TEXT NOT NULL, version INTEGER NOT NULL, kind TEXT NOT NULL, request_id TEXT NOT NULL,
    provider TEXT NOT NULL, model TEXT NOT NULL, revision TEXT NOT NULL, status TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS official_model_calls_session ON official_application_model_calls(session_id);
    CREATE UNIQUE INDEX IF NOT EXISTS official_model_unavailable ON official_application_model_calls
    (session_id,job_id,kind,request_id,provider,model,revision) WHERE status='unavailable'`)
  const record = db.prepare(`INSERT OR IGNORE INTO official_application_model_calls
    (session_id,job_id,version,kind,request_id,provider,model,revision,status) VALUES(?,?,?,?,?,?,?,?,?)`)
  const list = db.prepare(`SELECT job_id AS jobId, version, kind, provider, model, NULLIF(revision,'') AS revision, status
    FROM official_application_model_calls WHERE session_id=? ORDER BY rowid`)

  const forCall: ResolveApplicationCall = async (owner, sessionId, call) => {
    const selection = binding(storage, owner, sessionId)
    const key = [sessionId, call.jobId, call.version, call.kind, call.requestId] as const
    let actual: Resolved
    try { actual = await resolve(settings, owner, selection) }
    catch (error) {
      if (selection) record.run(...key, selection.provider, selection.model, selection.revision, 'unavailable')
      throw error
    }
    return { ...actual, recordInvocation() {
      record.run(...key, actual.config.provider, actual.config.model!, actual.revision, 'invoked')
    } }
  }
  async function validated(owner: string, preference: Selection | null): Promise<Selection> {
    const { provider, model, revision } = preference ?? await settings.chatModels(owner)
    if (!provider || !model) throw new ModelSettingsError(409, '请先在工作台配置主模型，再选择用于官网投递的模型。')
    const config = await settings.resolveChatSelection(owner, { provider, model, revision })
    return { provider: config.provider, model: config.model, revision }
  }
  return { forCall, validated, list: (sessionId: string) => list.all(sessionId) }
}
