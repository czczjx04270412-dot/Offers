import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { CareerTask, CareerTaskSummary } from './career-types'
import { normalizeCareerTask } from './careerCompatibility'
import type { InterviewHandoff } from './interviewLearning'
import type { InterviewCoachState } from './interviewCoach'
import { interviewSteps, interviewStepOpening } from './interviewGuide'
import type { ChatAttachment, ChatAttachmentSummary } from './chatAttachments'

export type Workspace = Record<string, any>
export type Snapshot = { data: Workspace | null; revision: number }
export type Project = { id: string; name: string; kind: string | null; created_at: string; updated_at: string }
export type Session = { id: number; uuid: string; session_title: string; scene_type: string; user_id: number; created_at: string; updated_at: string; project_id: string | null; career_task_id: string | null }
export type ChatMessage = { id: number; session_id: number; role: 'user' | 'ai'; content: string; thinking_mode: number; created_at: string; career_message_id?: string | null; partial?: number;
  reply_to_id?: number | null; client_request_id?: string | null; generation_request_id?: string | null; reply_error_code?: string | null; reply_retryable?: number | null;
  application_cards?: string | null }
export type ChatApplicationCard = { jobId: string; label: string }
export type OptionalModelSlot = 'auxiliary' | 'speech'
export type ChatGenerationFailure = { code: string; message: string; retryable: boolean; status?: number }
type ChatReceipt = { state: 'pending' | 'completed' | 'failed'; failure: string | null }
type StoredModel = { provider: string; model: string; secret: string; models?: string; baseUrl?: string | null; relayFamily?: string | null }

export class WorkspaceConflict extends Error {
  constructor(public current: Snapshot) { super('工作区已在其他页面更新，请保留副本后重新加载') }
}

export class LearningStorage {
  readonly db: DatabaseSync
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS clients (id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS workspaces (owner TEXT PRIMARY KEY, data TEXT NOT NULL, revision INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (id INTEGER PRIMARY KEY, uuid TEXT UNIQUE NOT NULL, owner TEXT NOT NULL,
        session_title TEXT NOT NULL, scene_type TEXT NOT NULL DEFAULT 'chat', user_id INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS sessions_owner ON sessions(owner, updated_at);
      CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK(role IN ('user','ai')), content TEXT NOT NULL, thinking_mode INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chat_attachments (
        message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE, summaries TEXT NOT NULL, payload TEXT NOT NULL, image_model TEXT);
      CREATE TABLE IF NOT EXISTS model_configs (owner TEXT PRIMARY KEY, provider TEXT NOT NULL, model TEXT NOT NULL, secret TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS optional_model_configs (
        owner TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        slot TEXT NOT NULL CHECK(slot IN ('auxiliary','speech')),
        provider TEXT NOT NULL, model TEXT NOT NULL, secret TEXT NOT NULL, PRIMARY KEY(owner,slot));
      CREATE TABLE IF NOT EXISTS career_tasks (id TEXT PRIMARY KEY, owner TEXT NOT NULL, source_key TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(owner,source_key));
      CREATE INDEX IF NOT EXISTS career_tasks_owner ON career_tasks(owner, updated_at);
      CREATE TABLE IF NOT EXISTS career_requests (task_id TEXT NOT NULL REFERENCES career_tasks(id) ON DELETE CASCADE, request_id TEXT NOT NULL, fingerprint TEXT NOT NULL, response TEXT NOT NULL, PRIMARY KEY(task_id,request_id));
      CREATE TABLE IF NOT EXISTS chat_projects (id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, kind TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS chat_projects_kind ON chat_projects(owner,kind) WHERE kind IS NOT NULL;
      CREATE TABLE IF NOT EXISTS interview_learning (
        session_id INTEGER PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        owner TEXT NOT NULL, source_session TEXT NOT NULL, report_revision TEXT NOT NULL, task_id TEXT NOT NULL,
        skill_id TEXT NOT NULL, snapshot TEXT NOT NULL, UNIQUE(owner,source_session,report_revision,task_id)
      );`)
    const addColumn = (table: string, name: string, definition: string) => {
      if (!(this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some(column => column.name === name)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`)
    }
    addColumn('sessions', 'project_id', 'TEXT REFERENCES chat_projects(id) ON DELETE CASCADE')
    addColumn('chat_attachments', 'image_model', 'TEXT')
    for (const table of ['model_configs', 'optional_model_configs']) {
      addColumn(table, 'models', "TEXT NOT NULL DEFAULT '[]'")
      addColumn(table, 'base_url', 'TEXT')
      addColumn(table, 'relay_family', 'TEXT')
    }
    addColumn('sessions', 'career_task_id', 'TEXT')
    addColumn('interview_learning', 'step_index', 'INTEGER NOT NULL DEFAULT 0')
    addColumn('interview_learning', 'step_start', 'INTEGER')
    addColumn('interview_learning', 'step_feedback', 'INTEGER')
    addColumn('interview_learning', 'coach_state', 'TEXT')
    addColumn('messages', 'career_message_id', 'TEXT')
    addColumn('messages', 'partial', 'INTEGER NOT NULL DEFAULT 0')
    addColumn('messages', 'client_request_id', 'TEXT')
    addColumn('messages', 'reply_to_id', 'INTEGER REFERENCES messages(id) ON DELETE CASCADE')
    addColumn('messages', 'application_cards', 'TEXT')
    addColumn('messages', 'generation_request_id', 'TEXT')
    addColumn('messages', 'reply_error_code', 'TEXT')
    addColumn('messages', 'reply_retryable', 'INTEGER')
    this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS chat_user_requests ON messages(session_id,client_request_id) WHERE client_request_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS chat_turn_replies ON messages(reply_to_id) WHERE reply_to_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS chat_regenerations (answer_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        request_id TEXT NOT NULL, PRIMARY KEY(answer_id, request_id));`)
    // Before receipts tracked failures, every row represented a completed regeneration.
    addColumn('chat_regenerations', 'state', "TEXT NOT NULL DEFAULT 'completed'")
    addColumn('chat_regenerations', 'failure', 'TEXT')
    this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS messages_career_id ON messages(session_id,career_message_id) WHERE career_message_id IS NOT NULL')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const row of this.db.prepare('SELECT owner,data FROM career_tasks').all() as { owner: string; data: string }[]) {
        const task = JSON.parse(row.data) as CareerTask
        normalizeCareerTask(task)
        this.restoreCareerPartial(task)
        this.attachCareerSession(row.owner, task)
        this.db.prepare('UPDATE career_tasks SET data=? WHERE owner=? AND id=?').run(JSON.stringify(task), row.owner, task.id)
      }
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  clientExists(id: string) { return Boolean(this.db.prepare('SELECT id FROM clients WHERE id=?').get(id)) }
  addClient(id: string) { this.db.prepare('INSERT INTO clients(id) VALUES (?)').run(id) }
  workspace(owner: string): Snapshot {
    const row = this.db.prepare('SELECT data,revision FROM workspaces WHERE owner=?').get(owner) as { data: string; revision: number } | undefined
    return row ? { data: JSON.parse(row.data), revision: row.revision } : { data: null, revision: 0 }
  }
  mutateWorkspace(owner: string, revision: number | null, mutate: (previous: Workspace | null) => Workspace): Snapshot {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const current = this.workspace(owner)
      if (revision !== null && current.revision !== revision) throw new WorkspaceConflict(current)
      const data = mutate(current.data)
      const next = { data, revision: current.revision + 1 }
      this.db.prepare('INSERT INTO workspaces(owner,data,revision) VALUES (?,?,?) ON CONFLICT(owner) DO UPDATE SET data=excluded.data,revision=excluded.revision')
        .run(owner, JSON.stringify(data), next.revision)
      this.db.exec('COMMIT')
      return next
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  sessions(owner: string) {
    return this.db.prepare('SELECT id,uuid,session_title,scene_type,user_id,created_at,updated_at,project_id,career_task_id FROM sessions WHERE owner=? ORDER BY updated_at DESC,id DESC').all(owner) as Session[]
  }
  session(owner: string, uuid: string) {
    return this.db.prepare('SELECT id,uuid,session_title,scene_type,user_id,created_at,updated_at,project_id,career_task_id FROM sessions WHERE owner=? AND uuid=?').get(owner, uuid) as Session | undefined
  }
  addSession(owner: string, title: string, projectId: string | null = null) {
    const uuid = randomUUID()
    const now = new Date().toISOString()
    this.db.prepare('INSERT INTO sessions(uuid,owner,session_title,created_at,updated_at,project_id) VALUES (?,?,?,?,?,?)').run(uuid, owner, title, now, now, projectId)
    return this.session(owner, uuid)!
  }
  rename(owner: string, uuid: string, title: string) {
    return this.db.prepare('UPDATE sessions SET session_title=?,updated_at=? WHERE owner=? AND uuid=?').run(title, new Date().toISOString(), owner, uuid).changes
  }
  deleteSession(owner: string, uuid: string) {
    const session = this.session(owner, uuid)
    if (!session) return 0
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (session.career_task_id) this.db.prepare('DELETE FROM career_tasks WHERE owner=? AND id=?').run(owner, session.career_task_id)
      const changes = this.db.prepare('DELETE FROM sessions WHERE owner=? AND uuid=?').run(owner, uuid).changes
      this.db.exec('COMMIT'); return changes
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  projects(owner: string) { return this.db.prepare('SELECT id,name,kind,created_at,updated_at FROM chat_projects WHERE owner=? ORDER BY created_at,id').all(owner) as Project[] }
  saveInterviewLearning(owner: string, snapshot: InterviewHandoff, title: string, skillId: string, opening: string, ensureIdle: (uuid: string) => void) {
    const { session_id: sourceSession, report_revision: revision } = snapshot.source
    const taskId = snapshot.selected_task_id ?? ''
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.db.prepare(`SELECT s.id,s.uuid,l.report_revision FROM interview_learning l JOIN sessions s ON s.id=l.session_id
        WHERE l.owner=? AND s.owner=? AND l.source_session=? AND l.task_id=? AND (?='' OR l.report_revision=?)`)
        .get(owner, owner, sourceSession, taskId, taskId, revision) as { id: number; uuid: string; report_revision: string } | undefined
      if (existing) {
        if (existing.report_revision !== revision) {
          ensureIdle(existing.uuid)
          this.db.prepare('UPDATE interview_learning SET report_revision=?, snapshot=?, coach_state=NULL WHERE session_id=?')
            .run(revision, JSON.stringify(snapshot), existing.id)
          this.writeInterviewStep(existing.id, 0, opening)
        }
        this.db.exec('COMMIT')
        return { sessionUuid: existing.uuid, reused: true }
      }
      const projects = this.projects(owner)
      const project = projects.find(item => item.kind === 'interview')
        || projects.find(item => ['模拟面试', '面试复盘'].includes(item.name.trim()))
        || this.addProject(owner, '模拟面试', 'interview')
      const session = this.addSession(owner, Array.from(title).slice(0, 100).join(''), project.id)
      this.db.prepare("UPDATE sessions SET scene_type='interview-learning' WHERE id=?").run(session.id)
      this.db.prepare(`INSERT INTO interview_learning(session_id,owner,source_session,report_revision,task_id,skill_id,snapshot)
        VALUES(?,?,?,?,?,?,?)`).run(session.id, owner, sourceSession, revision, taskId, skillId, JSON.stringify(snapshot))
      this.writeInterviewStep(session.id, 0, opening)
      this.db.exec('COMMIT')
      return { sessionUuid: session.uuid, reused: false }
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  interviewLearning(owner: string, uuid: string): { snapshot: InterviewHandoff; skillId: string; stepIndex: number; startId: number; feedbackId: number | null; coach?: InterviewCoachState } | undefined {
    const row = this.db.prepare(`SELECT s.id,l.snapshot,l.skill_id,l.step_index,l.step_start,l.step_feedback,l.coach_state FROM interview_learning l JOIN sessions s ON s.id=l.session_id
      WHERE l.owner=? AND s.owner=? AND s.uuid=?`).get(owner, owner, uuid) as { id: number; snapshot: string; skill_id: string; step_index: number; step_start: number | null; step_feedback: number | null; coach_state: string | null } | undefined
    if (!row) return undefined
    const snapshot = JSON.parse(row.snapshot) as InterviewHandoff
    // Old chats acquire a guided starting point without losing any conversation.
    if (row.step_start == null) {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const current = this.db.prepare('SELECT step_start FROM interview_learning WHERE session_id=?').get(row.id)
        if (current?.step_start == null) {
          const history = this.messages(row.id)
          const onlyGreeting = history.length === 1 && history[0].role === 'ai' ? history[0].id : undefined
          this.writeInterviewStep(row.id, 0, interviewStepOpening(interviewSteps(snapshot)[0]), onlyGreeting)
        }
        this.db.exec('COMMIT')
      } catch (error) { this.db.exec('ROLLBACK'); throw error }
      return this.interviewLearning(owner, uuid)
    }
    const coach = row.coach_state ? JSON.parse(row.coach_state) as InterviewCoachState : undefined
    return { snapshot, skillId: row.skill_id, stepIndex: row.step_index, startId: row.step_start, feedbackId: row.step_feedback, coach }
  }
  startInterviewCoach(session: Session, revision: string, coach: InterviewCoachState, opening: string) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = this.db.prepare('UPDATE interview_learning SET coach_state=? WHERE session_id=? AND report_revision=? AND coach_state IS NULL')
        .run(JSON.stringify(coach), session.id, revision)
      if (result.changes) {
        const history = this.messages(session.id)
        const openingId = history.length === 1 && history[0].role === 'ai' ? history[0].id : undefined
        this.writeInterviewStep(session.id, 0, opening, openingId)
      }
      this.db.exec('COMMIT')
      return Boolean(result.changes)
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  private writeInterviewStep(sessionId: number, index: number, opening: string, greetingId?: number) {
    const now = new Date().toISOString()
    if (greetingId) this.db.prepare('UPDATE messages SET content=? WHERE id=? AND session_id=?').run(opening, greetingId, sessionId)
    const id = greetingId ?? this.db.prepare("INSERT INTO messages(session_id,role,content,created_at) VALUES(?,'ai',?,?)").run(sessionId, opening, now).lastInsertRowid
    this.db.prepare('UPDATE interview_learning SET step_index=?,step_start=?,step_feedback=NULL WHERE session_id=?').run(index, id, sessionId)
    this.db.prepare('UPDATE sessions SET updated_at=? WHERE id=?').run(now, sessionId)
  }
  advanceInterview(session: Session, index: number, opening: string, startId: number, feedbackId: number, coach?: InterviewCoachState) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const ready = this.db.prepare(`SELECT 1 FROM interview_learning WHERE session_id=? AND step_index=? AND step_start=? AND step_feedback=?
        AND step_feedback=(SELECT MAX(id) FROM messages WHERE session_id=?)`).get(session.id, index - 1, startId, feedbackId, session.id)
      if (ready) {
        this.writeInterviewStep(session.id, index, opening)
        if (coach) this.db.prepare('UPDATE interview_learning SET coach_state=? WHERE session_id=?').run(JSON.stringify(coach), session.id)
      }
      this.db.exec('COMMIT')
      return Boolean(ready)
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  project(owner: string, id: string) { return this.projects(owner).find(project => project.id === id) }
  addProject(owner: string, name: string, kind: string | null = null) {
    const id = randomUUID(), timestamp = new Date().toISOString()
    this.db.prepare('INSERT INTO chat_projects(id,owner,name,kind,created_at,updated_at) VALUES (?,?,?,?,?,?)').run(id, owner, name, kind, timestamp, timestamp)
    return this.project(owner, id)!
  }
  deleteProject(owner: string, id: string) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('DELETE FROM career_tasks WHERE owner=? AND id IN (SELECT career_task_id FROM sessions WHERE owner=? AND project_id=?)').run(owner, owner, id)
      const changes = this.db.prepare('DELETE FROM chat_projects WHERE owner=? AND id=?').run(owner, id).changes
      this.db.exec('COMMIT'); return changes
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  /** Called inside the career transaction: native history and evidence IDs commit together. */
  private attachCareerSession(owner: string, task: CareerTask) {
    let session = task.sessionUuid && this.session(owner, task.sessionUuid)
    if (!session) {
      const project = this.db.prepare("SELECT id FROM chat_projects WHERE owner=? AND kind='resume'").get(owner) as { id: string } | undefined
      task.projectId = project?.id || this.addProject(owner, '简历优化', 'resume').id
      const title = typeof task.originalResume.title === 'string' ? task.originalResume.title.trim().replace(/\.(?:pdf|docx?|odt)$/i, '') : ''
      task.title = title || '简历访谈'
      session = this.addSession(owner, task.title, task.projectId)
      task.sessionUuid = session.uuid
      this.db.prepare("UPDATE sessions SET scene_type='career',career_task_id=?,created_at=?,updated_at=? WHERE id=?").run(task.id, task.createdAt, task.updatedAt, session.id)
    }
    this.syncCareerMessages(session.id, task)
  }
  private syncCareerMessages(sessionId: number, task: CareerTask) {
    // Remove only retired career projections (e.g. a replaced partial), never unrelated messages.
    const ids = new Set(task.messages.map(message => message.id))
    for (const row of this.db.prepare('SELECT id,career_message_id FROM messages WHERE session_id=? AND career_message_id IS NOT NULL').all(sessionId) as { id: number; career_message_id: string }[]) {
      if (!ids.has(row.career_message_id)) this.db.prepare('DELETE FROM messages WHERE id=?').run(row.id)
    }
    for (const message of task.messages) this.db.prepare(`INSERT INTO messages(session_id,role,content,created_at,career_message_id,partial) VALUES (?,?,?,?,?,?)
      ON CONFLICT(session_id,career_message_id) WHERE career_message_id IS NOT NULL DO UPDATE SET content=excluded.content,partial=excluded.partial`)
      .run(sessionId, message.role === 'assistant' ? 'ai' : 'user', message.content, message.createdAt, message.id, message.partial ? 1 : 0)
    this.db.prepare('UPDATE sessions SET updated_at=? WHERE id=?').run(task.updatedAt, sessionId)
  }
  messages(id: number) { return this.db.prepare('SELECT * FROM messages WHERE session_id=? ORDER BY COALESCE(reply_to_id,id),id').all(id) as ChatMessage[] }
  savedChatRequest(sessionId: number, requestId: string) {
    return this.db.prepare(`SELECT m.id,m.content,a.payload FROM messages m LEFT JOIN chat_attachments a ON a.message_id=m.id
      WHERE m.session_id=? AND m.client_request_id=?`).get(sessionId, requestId) as { id: number; content: string; payload: string | null } | undefined
  }
  claimChatRegeneration(answerId: number, requestId: string) {
    const claim = this.db.prepare("INSERT INTO chat_regenerations(answer_id,request_id,state) VALUES(?,?,'pending') ON CONFLICT DO NOTHING").run(answerId, requestId)
    if (claim.changes) return
    const row = this.db.prepare('SELECT state,failure FROM chat_regenerations WHERE answer_id=? AND request_id=?').get(answerId, requestId) as ChatReceipt
    return { state: row.state, failure: row.failure && JSON.parse(row.failure) as ChatGenerationFailure }
  }
  recoverChatRegenerations() {
    // This service has one loopback listener. At service startup its previous streams are gone.
    const failure: ChatGenerationFailure = { code: 'provider', message: '服务重启中断了这次生成，可以重新生成。', retryable: true }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare(`UPDATE messages SET reply_error_code=?,reply_retryable=1 WHERE id IN
        (SELECT r.answer_id FROM chat_regenerations r WHERE r.state='pending' AND NOT EXISTS
          (SELECT 1 FROM chat_regenerations newer WHERE newer.answer_id=r.answer_id AND newer.rowid>r.rowid))`).run(failure.code)
      this.db.prepare("UPDATE chat_regenerations SET state='failed',failure=? WHERE state='pending'").run(JSON.stringify(failure))
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  recordChatFailure(answerId: number, failure: ChatGenerationFailure, generationId?: string) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const updated = !generationId || this.db.prepare(`UPDATE chat_regenerations SET state='failed',failure=?
        WHERE answer_id=? AND request_id=? AND state='pending'`).run(JSON.stringify(failure), answerId, generationId).changes
      if (updated) this.db.prepare('UPDATE messages SET reply_error_code=?,reply_retryable=? WHERE id=?').run(failure.code, Number(failure.retryable), answerId)
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  saveChatReply(sessionId: number, answerId: number, existingReplyId: number | undefined, content: string, mode: number, partial: boolean,
    generationId?: string, applicationCards?: ChatApplicationCard[]) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const now = new Date().toISOString()
      const cards = applicationCards ? JSON.stringify(applicationCards) : null
      let id = existingReplyId
      if (id !== undefined) {
        const update = this.db.prepare(`UPDATE messages SET content=?,thinking_mode=?,partial=?,reply_to_id=?,generation_request_id=?,application_cards=?
          WHERE id=? AND session_id=? AND role='ai'`).run(content, mode, Number(partial), answerId, generationId ?? null, cards, id, sessionId)
        if (!update.changes) throw new Error('Chat reply has changed')
      } else {
        const result = this.db.prepare(`INSERT INTO messages(session_id,role,content,thinking_mode,created_at,partial,reply_to_id,generation_request_id,application_cards)
          VALUES (?,'ai',?,?,?,?,?,?,?)`).run(sessionId, content, mode, now, Number(partial), answerId, generationId ?? null, cards)
        id = Number(result.lastInsertRowid)
      }
      if (!partial) {
        this.db.prepare('UPDATE messages SET reply_error_code=NULL,reply_retryable=NULL WHERE id=?').run(answerId)
        if (generationId) {
          const updated = this.db.prepare(`UPDATE chat_regenerations SET state='completed' WHERE answer_id=? AND request_id=? AND state='pending'`).run(answerId, generationId)
          if (!updated.changes) throw new Error('Chat regeneration already settled')
        }
      }
      this.db.prepare('UPDATE sessions SET updated_at=? WHERE id=?').run(now, sessionId)
      this.db.exec('COMMIT')
      return id
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  attachmentSummaries(sessionId: number) {
    const rows = this.db.prepare(`SELECT chat_attachments.message_id, summaries FROM chat_attachments
      JOIN messages ON messages.id=chat_attachments.message_id WHERE messages.session_id=?`).all(sessionId) as Array<{ message_id: number; summaries: string }>
    return new Map(rows.map(row => [row.message_id, JSON.parse(row.summaries) as ChatAttachmentSummary[]]))
  }
  recentChatAttachments(sessionId: number, throughMessageId = Number.MAX_SAFE_INTEGER) {
    const rows = this.db.prepare(`SELECT chat_attachments.message_id, payload, image_model FROM chat_attachments
      JOIN messages ON messages.id=chat_attachments.message_id WHERE messages.session_id=? AND messages.id<=?
      ORDER BY chat_attachments.message_id DESC LIMIT 3`).all(sessionId, throughMessageId) as Array<{ message_id: number; payload: string; image_model: string | null }>
    return new Map(rows.map(row => [row.message_id, { attachments: JSON.parse(row.payload) as ChatAttachment[], imageModel: row.image_model }]))
  }
  recordAttachmentImageModel(messageId: number, imageModel: string) {
    this.db.prepare('UPDATE chat_attachments SET image_model=? WHERE message_id=?').run(imageModel, messageId)
  }
  addMessage(session: Session, role: 'user' | 'ai', content: string, mode = 0, guideStartId?: number, coach?: InterviewCoachState,
    coachAdvance?: { index: number; opening: string }, attachments?: ChatAttachment[], clientRequestId?: string) {
    const now = new Date().toISOString()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = this.db.prepare('INSERT INTO messages(session_id,role,content,thinking_mode,created_at,client_request_id) VALUES (?,?,?,?,?,?)').run(session.id, role, content, mode, now, clientRequestId ?? null)
      if (attachments?.length) {
        const summaries = attachments.map(({ kind, name }) => ({ kind, name }))
        this.db.prepare('INSERT INTO chat_attachments(message_id,summaries,payload) VALUES (?,?,?)')
          .run(result.lastInsertRowid, JSON.stringify(summaries), JSON.stringify(attachments))
      }
      if (coach) this.db.prepare('UPDATE interview_learning SET coach_state=?, step_feedback=? WHERE session_id=?')
        .run(JSON.stringify(coach), guideStartId === undefined ? null : result.lastInsertRowid, session.id)
      else if (guideStartId !== undefined) this.db.prepare('UPDATE interview_learning SET step_feedback=? WHERE session_id=? AND step_start=?')
        .run(result.lastInsertRowid, session.id, guideStartId)
      if (coachAdvance) this.writeInterviewStep(session.id, coachAdvance.index, coachAdvance.opening)
      else this.db.prepare('UPDATE sessions SET updated_at=? WHERE id=?').run(now, session.id)
      this.db.exec('COMMIT')
      return Number(result.lastInsertRowid)
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  deleteMessage(owner: string, id: number) {
    return this.db.prepare('DELETE FROM messages WHERE id=? AND session_id IN (SELECT id FROM sessions WHERE owner=?)').run(id, owner).changes
  }
  model(owner: string) {
    return this.db.prepare('SELECT provider,model,secret,models,base_url AS baseUrl,relay_family AS relayFamily FROM model_configs WHERE owner=?').get(owner) as StoredModel | undefined
  }
  saveModel(owner: string, provider: string, model: string, secret: string, models: string[] = [], baseUrl?: string, relayFamily?: string) {
    this.db.prepare(`INSERT INTO model_configs(owner,provider,model,secret,models,base_url,relay_family) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(owner) DO UPDATE SET provider=excluded.provider,model=excluded.model,secret=excluded.secret,models=excluded.models,base_url=excluded.base_url,relay_family=excluded.relay_family`)
      .run(owner, provider, model, secret, JSON.stringify(models), baseUrl ?? null, relayFamily ?? null)
  }
  optionalModel(owner: string, slot: OptionalModelSlot) {
    return this.db.prepare('SELECT provider,model,secret,models,base_url AS baseUrl,relay_family AS relayFamily FROM optional_model_configs WHERE owner=? AND slot=?').get(owner, slot) as StoredModel | undefined
  }
  saveOptionalModel(owner: string, slot: OptionalModelSlot, { provider, model, secret, models = '[]', baseUrl, relayFamily }: StoredModel) {
    this.db.prepare(`INSERT INTO optional_model_configs(owner,slot,provider,model,secret,models,base_url,relay_family) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(owner,slot) DO UPDATE SET provider=excluded.provider,model=excluded.model,secret=excluded.secret,models=excluded.models,base_url=excluded.base_url,relay_family=excluded.relay_family`)
      .run(owner, slot, provider, model, secret, models, baseUrl ?? null, relayFamily ?? null)
  }
  deleteOptionalModel(owner: string, slot: OptionalModelSlot) {
    this.db.prepare('DELETE FROM optional_model_configs WHERE owner=? AND slot=?').run(owner, slot)
  }
  careerTask(owner: string, id: string): CareerTask | undefined {
    const row = this.db.prepare('SELECT data FROM career_tasks WHERE owner=? AND id=?').get(owner, id) as { data: string } | undefined
    if (!row) return undefined
    const task = this.restoreCareerPartial(JSON.parse(row.data))
    // Normal reads (including active streams) remain read-only. A legacy snapshot is
    // repaired once, atomically with its native messages and without changing revision.
    if (normalizeCareerTask(task)) this.saveCareerProgress(owner, task)
    return task
  }
  /** The native message is the durable partial owner; avoid rewriting resume JSON for every token. */
  private restoreCareerPartial(task: CareerTask): CareerTask {
    const messageId = task.pendingOperation?.assistantMessageId
    if (messageId && task.sessionUuid) {
      const row = this.db.prepare('SELECT m.content,m.created_at,m.partial FROM messages m JOIN sessions s ON s.id=m.session_id WHERE s.uuid=? AND s.career_task_id=? AND m.career_message_id=?').get(task.sessionUuid, task.id, messageId) as { content: string; created_at: string; partial: number } | undefined
      if (row?.partial) {
        task.messages = task.messages.filter(message => message.id !== messageId)
        task.messages.push({ id: messageId, role: 'assistant', content: row.content, createdAt: row.created_at, partial: true })
      }
    }
    return task
  }
  saveCareerPartial(owner: string, task: CareerTask, message: CareerTask['messages'][number]) {
    const session = task.sessionUuid && this.session(owner, task.sessionUuid)
    if (!session || session.career_task_id !== task.id) throw new Error('职业访谈对话不存在')
    this.db.prepare(`INSERT INTO messages(session_id,role,content,created_at,career_message_id,partial) VALUES (?,'ai',?,?,?,1)
      ON CONFLICT(session_id,career_message_id) WHERE career_message_id IS NOT NULL DO UPDATE SET content=excluded.content,partial=1`)
      .run(session.id, message.content, message.createdAt, message.id)
  }
  careerBySource(owner: string, key: string): CareerTask | undefined {
    const row = this.db.prepare('SELECT id FROM career_tasks WHERE owner=? AND source_key=?').get(owner, key) as { id: string } | undefined
    return row && this.careerTask(owner, row.id)
  }
  careerTasks(owner: string): CareerTaskSummary[] {
    return (this.db.prepare('SELECT data FROM career_tasks WHERE owner=? ORDER BY updated_at DESC LIMIT 100').all(owner) as { data: string }[]).map(row => {
      const { id, revision, title, createdAt, updatedAt, status, score, originalScore, sourceKey, resumeVersion } = JSON.parse(row.data) as CareerTask
      return { id, revision, title, createdAt, updatedAt, status, score, originalScore, sourceKey, resumeVersion }
    })
  }
  createCareerTask(owner: string, task: CareerTask) {
    const existing = this.careerBySource(owner, task.sourceKey)
    if (existing) return existing
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.attachCareerSession(owner, task)
      this.db.prepare('INSERT INTO career_tasks(id,owner,source_key,revision,updated_at,data) VALUES (?,?,?,?,?,?)').run(task.id, owner, task.sourceKey, task.revision, task.updatedAt, JSON.stringify(task))
      this.db.exec('COMMIT'); return task
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  saveCareerProgress(owner: string, task: CareerTask) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.attachCareerSession(owner, task)
      const updated = this.db.prepare('UPDATE career_tasks SET data=?,updated_at=? WHERE owner=? AND id=? AND revision=?').run(JSON.stringify(task), task.updatedAt, owner, task.id, task.revision)
      if (!updated.changes) throw new Error('职业任务版本冲突')
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  careerReceipt(owner: string, id: string, requestId: string) {
    const row = this.db.prepare('SELECT r.fingerprint,r.response,t.data FROM career_requests r JOIN career_tasks t ON t.id=r.task_id WHERE t.owner=? AND t.id=? AND r.request_id=?').get(owner, id, requestId) as { fingerprint: string; response: string; data: string } | undefined
    if (!row) return undefined
    const task = JSON.parse(row.response) as CareerTask, current = JSON.parse(row.data) as CareerTask
    // Old receipts retain their exact domain snapshot but must navigate to the migrated session.
    task.sessionUuid ||= current.sessionUuid; task.projectId ||= current.projectId
    return { fingerprint: row.fingerprint, task }
  }
  saveCareerTask(owner: string, expected: number, task: CareerTask, requestId: string, fingerprint: string, workspaceMutation?: (previous: Workspace | null) => Workspace) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (workspaceMutation) {
        const current = this.workspace(owner)
        const data = workspaceMutation(current.data)
        this.db.prepare('INSERT INTO workspaces(owner,data,revision) VALUES (?,?,?) ON CONFLICT(owner) DO UPDATE SET data=excluded.data,revision=excluded.revision')
          .run(owner, JSON.stringify(data), current.revision + 1)
      }
      this.attachCareerSession(owner, task)
      const updated = this.db.prepare('UPDATE career_tasks SET data=?,revision=?,updated_at=? WHERE owner=? AND id=? AND revision=?')
        .run(JSON.stringify(task), task.revision, task.updatedAt, owner, task.id, expected)
      if (!updated.changes) throw new Error('职业任务版本冲突')
      this.db.prepare('INSERT INTO career_requests(task_id,request_id,fingerprint,response) VALUES (?,?,?,?)').run(task.id, requestId, fingerprint, JSON.stringify(task))
      this.db.exec('COMMIT')
      return task
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  close() { this.db.close() }
}
