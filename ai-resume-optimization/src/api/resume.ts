import type { ResumeData } from '@resume/types/resume'
import { normalizeResumes } from '@resume/utils/resumePersistence'
import type { SaveSnapshot } from '@resume/utils/workspaceSaveQueue'

export interface ResumeCollection { resumes: ResumeData[] }
let pageSnapshot: SaveSnapshot<ResumeCollection> = { data: null, revision: 0 }

export async function getResumesAPI(): Promise<SaveSnapshot<ResumeCollection>> {
  return structuredClone(pageSnapshot)
}

export async function saveResumesAPI(
  data: ResumeCollection,
  revision: number,
  _keepalive = false,
): Promise<SaveSnapshot<ResumeCollection>> {
  if (revision !== pageSnapshot.revision) {
    const message = '当前页面的简历版本已更新，请重新读取后再试。'
    throw Object.assign(new Error(message), {
      response: { status: 409, data: { message, current: structuredClone(pageSnapshot) } },
    })
  }
  pageSnapshot = { data: { resumes: normalizeResumes(data.resumes) }, revision: revision + 1 }
  return structuredClone(pageSnapshot)
}
