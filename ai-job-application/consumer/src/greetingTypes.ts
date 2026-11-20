export interface GeneratedGreetingSource {
  resumeRevision: string
  sourceSnapshotHash: string
  wordCount: number
}
export interface GreetingTemplate {
  id: string
  name: string
  method: 'template' | 'ai'
  template: string
  resumeId: string
  wordCount: number
  generatedFrom?: GeneratedGreetingSource
}
export interface GreetingSettings {
  version: 3
  templates: GreetingTemplate[]
  activeTemplateId: string
  autoSend: boolean
}
