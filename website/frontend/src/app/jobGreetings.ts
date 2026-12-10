import type { RootState } from '@/shared/store'
import {
  createResumeSnapshot,
  resumeSnapshotHash,
} from '@resume/api/resume-ai-document'

export function createJobGreetingSource(getState: () => RootState) {
  return async (id: string) => {
    const state = getState()
    const ownerId = state.user.userId
    if (
      state.resume.storageUserId !== ownerId ||
      !state.resume.loaded ||
      state.resume.loadRequestId
    ) {
      throw new Error('当前用户的简历尚未加载完成，请稍后重试。')
    }
    const resume = state.resume.resumes.find((item) => item.id === id)
    if (!resume) throw new Error('所选简历已删除，请重新选择。')
    const resumeDocument: ReturnType<typeof createResumeSnapshot>['document'] =
      resume.importNeedsReview && resume.sourceText?.trim()
        ? {
            schemaVersion: 'resume-document-v1',
            identity: {
              fullName: resume.basic.name || null,
              headline: resume.basic.title || null,
              contacts: [],
            },
            sections: [
              {
                sectionId: 'imported-source',
                sectionType: 'OTHER',
                title: '简历原文',
                blocks: [
                  {
                    blockId: 'imported-source-body',
                    blockType: 'OTHER',
                    title: resume.title,
                    subtitle: null,
                    dateRange: null,
                    location: null,
                    body: resume.sourceText,
                    bullets: [],
                  },
                ],
              },
            ],
          }
        : createResumeSnapshot(resume).document
    return {
      ownerId,
      revision: resume.updatedAt,
      resumeDocument,
      sourceSnapshotHash: await resumeSnapshotHash(resumeDocument),
    }
  }
}
