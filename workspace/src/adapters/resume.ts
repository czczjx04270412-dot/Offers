import { useAppSelector } from '@/shared/store/hooks'

export function useWorkspaceResumes() {
  const userId = useAppSelector((state) => state.user.userId)
  const resumeState = useAppSelector((state) => state.resume)
  const sessions = useAppSelector((state) => state.optimization.sessions)
  const resumes = resumeState.storageUserId === userId ? resumeState.resumes : []
  const optimizations = resumes.flatMap((resume) => {
    const session = sessions[resume.id]
    return session?.completed ? [{ resume, session, completed: session.completed }] : []
  })
  return { resumes, optimizations }
}
