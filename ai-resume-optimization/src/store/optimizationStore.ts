import { createSlice, type PayloadAction } from '@reduxjs/toolkit'
import type { ResumeData } from '@resume/types/resume'
import type { OptimizationResult, ResumeChange } from '@resume/api/resume-optimization'
import type { ResumeLayout } from '@resume/lib/resume-layout.mjs'
import type { RequirementMatch } from '@resume/api/resume-match'

export interface CompletedOptimization {
  original: ResumeData
  optimized: ResumeData
  layout?: ResumeLayout
  result: OptimizationResult
  requirements?: RequirementMatch[]
  matchError?: string
  confirmed: boolean
}
interface Session { jobDescription: string; completed?: CompletedOptimization; applied?: ResumeChange[] }
// 仅驻留本次页面会话；不接入原件存储、localStorage 或数据库。
const initialState: { sessions: Record<string, Session> } = { sessions: {} }
const slice = createSlice({ name: 'optimization', initialState, reducers: {
  setOptimizationJob(state, action: PayloadAction<{ id: string; text: string }>) {
    state.sessions[action.payload.id] = { ...state.sessions[action.payload.id], jobDescription: action.payload.text, completed: undefined }
  },
  setOptimizationResult(state, action: PayloadAction<{ id: string; completed: CompletedOptimization }>) {
    const session = state.sessions[action.payload.id]
    if (session) session.completed = action.payload.completed
  },
  setOptimizationMatch(state, action: PayloadAction<{ id: string; requirements?: RequirementMatch[]; error?: string }>) {
    const completed = state.sessions[action.payload.id]?.completed
    if (completed) { completed.requirements = action.payload.requirements; completed.matchError = action.payload.error }
  },
  confirmOptimization(state, action: PayloadAction<string>) {
    const session = state.sessions[action.payload]
    if (session?.completed) { session.completed.confirmed = true; session.applied = session.completed.result.changes }
  },
  resetOptimizationResult(state, action: PayloadAction<string>) {
    const session = state.sessions[action.payload]
    if (session) delete session.completed
  },
  clearAppliedOptimization(state, action: PayloadAction<string>) {
    const session = state.sessions[action.payload]
    if (session) { delete session.applied; delete session.completed }
  },
} })
export const { setOptimizationJob, setOptimizationResult, setOptimizationMatch, confirmOptimization, resetOptimizationResult, clearAppliedOptimization } = slice.actions
export default slice.reducer
