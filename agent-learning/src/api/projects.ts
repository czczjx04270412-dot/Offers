import httpInstance from '@learning/utils/http'
import type { IChatProject } from '@learning/types/chat'

export const listChatProjects = async (): Promise<IChatProject[]> => (await httpInstance({ url: '/chat/projects', method: 'get' })).data
export const addChatProject = async (name: string): Promise<IChatProject> => (await httpInstance({ url: '/chat/projects', method: 'post', data: { name } })).data
export const deleteChatProject = (id: string) => httpInstance({ url: `/chat/projects/${encodeURIComponent(id)}`, method: 'delete' })
