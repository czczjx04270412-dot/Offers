import type { GreetingSettings, GreetingTemplate } from './greetingTypes'
export type { GreetingSettings, GreetingTemplate } from './greetingTypes'

export const defaultGreetingText =
  '您好，我对贵公司的{job_title}岗位很感兴趣，希望有机会进一步沟通。'
export const greetingWordCountRange = { min: 60, max: 260, step: 20 }
const greetingWordCounts = Array.from(
  {
    length:
      (greetingWordCountRange.max - greetingWordCountRange.min) /
        greetingWordCountRange.step +
      1,
  },
  (_, index) =>
    greetingWordCountRange.min + index * greetingWordCountRange.step,
)
export const defaultGreetingSettings: GreetingSettings = {
  version: 3,
  templates: ['Agent 开发', 'AI 产品'].map((name, index) => ({
    id: index === 0 ? 'agent-development' : 'ai-product',
    name,
    method: 'template',
    template: defaultGreetingText,
    resumeId: '',
    wordCount: greetingWordCountRange.min,
  })),
  activeTemplateId: 'agent-development',
  autoSend: false,
}
const key = (ownerId: string) => `knowvia-greeting-settings:${ownerId}`
export function greetingTextLength(text: string): number {
  return Array.from(text.replace(/\s/gu, '')).length
}
export function activeGreetingTemplate(
  settings: GreetingSettings,
): GreetingTemplate {
  const template = settings.templates.find(
    (item) => item.id === settings.activeTemplateId,
  )
  if (!template) throw new Error('请选择要使用的招呼模板。')
  return template
}
function validateTemplate(value: GreetingTemplate) {
  if (
    !value ||
    typeof value.id !== 'string' ||
    !value.id ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    value.name.length > 80 ||
    !['template', 'ai'].includes(value.method) ||
    typeof value.template !== 'string' ||
    (value.method === 'template' && !value.template.trim()) ||
    value.template.length > 500 ||
    /[{}]/u.test(value.template.replace(/\{company\}|\{job_title\}/gu, '')) ||
    typeof value.resumeId !== 'string' ||
    !greetingWordCounts.includes(value.wordCount)
  ) {
    throw new Error('请核对模板名称、招呼内容、生成字数和绑定简历。')
  }
  const generated = value.generatedFrom
  if (
    generated &&
    (typeof generated.resumeRevision !== 'string' ||
      typeof generated.sourceSnapshotHash !== 'string' ||
      !greetingWordCounts.includes(generated.wordCount))
  )
    throw new Error('已生成模板的简历版本无法读取，请重新生成。')
}
export function validateGreetingSettings(value: GreetingSettings) {
  if (
    !value ||
    value.version !== 3 ||
    !Array.isArray(value.templates) ||
    typeof value.autoSend !== 'boolean' ||
    new Set(value.templates.map((item) => item.id)).size !==
      value.templates.length
  ) {
    throw new Error('招呼设置无法读取，请重新保存。')
  }
  value.templates.forEach(validateTemplate)
  if (value.templates.length) activeGreetingTemplate(value)
  else if (value.activeTemplateId !== '')
    throw new Error('请选择有效的招呼模板。')
}
export function readGreetingSettings(ownerId: string): GreetingSettings {
  const raw = localStorage.getItem(key(ownerId))
  if (!raw) return structuredClone(defaultGreetingSettings)
  const value = JSON.parse(raw)
  if (value.version === 3) {
    const migrated = {
      ...value,
      templates: value.templates.map((item: GreetingTemplate) => {
        // Earlier settings accepted 50–500 in ten-character steps.
        const previous = item.wordCount
        if (
          !Number.isInteger(previous) ||
          previous < 50 ||
          previous > 500 ||
          previous % 10 !== 0
        )
          return item
        const wordCount = Math.min(
          greetingWordCountRange.max,
          Math.max(
            greetingWordCountRange.min,
            Math.round(previous / greetingWordCountRange.step) *
              greetingWordCountRange.step,
          ),
        )
        return wordCount === previous
          ? item
          : { ...item, wordCount, generatedFrom: undefined }
      }),
    }
    validateGreetingSettings(migrated)
    return migrated
  }
  const previous =
    value.version === 2
      ? value.templates
      : [
          {
            id: 'legacy-template',
            name: '原有模板',
            method: value.method,
            template: value.template,
            resumeId: value.resumeId,
          },
          ...structuredClone(defaultGreetingSettings.templates),
        ]
  if (!Array.isArray(previous)) throw new Error('原有招呼设置无法读取。')
  const oldDefault =
    '您好，我对{company}的{job_title}岗位很感兴趣，希望有机会进一步沟通。'
  const templates = previous.map((item) => ({
    id: item.id,
    name: item.name,
    method: item.method,
    template:
      !item.template || item.template === oldDefault
        ? defaultGreetingText
        : item.template,
    resumeId: item.resumeId || '',
    wordCount: greetingWordCountRange.min,
  }))
  const migrated: GreetingSettings = {
    version: 3,
    templates,
    activeTemplateId:
      value.version === 2 ? value.activeTemplateId : 'legacy-template',
    autoSend: value.autoSend,
  }
  validateGreetingSettings(migrated)
  return migrated
}
export function saveGreetingSettings(ownerId: string, value: GreetingSettings) {
  validateGreetingSettings(value)
  localStorage.setItem(key(ownerId), JSON.stringify(value))
}

function withoutTemplate(
  settings: GreetingSettings,
  id: string,
): GreetingSettings {
  const index = settings.templates.findIndex((item) => item.id === id)
  const templates = settings.templates.filter((item) => item.id !== id)
  const activeTemplateId =
    settings.activeTemplateId === id
      ? templates[Math.min(index, templates.length - 1)]?.id || ''
      : settings.activeTemplateId
  return { ...settings, templates, activeTemplateId }
}

export function deleteGreetingTemplate(
  ownerId: string,
  draft: GreetingSettings,
): GreetingSettings {
  const next = withoutTemplate(draft, draft.activeTemplateId)
  // Delete against the latest saved collection while retaining other unsaved form edits.
  const saved = withoutTemplate(
    readGreetingSettings(ownerId),
    draft.activeTemplateId,
  )
  if (saved.templates.some((item) => item.id === next.activeTemplateId))
    saved.activeTemplateId = next.activeTemplateId
  saveGreetingSettings(ownerId, saved)
  const templates = [
    ...next.templates,
    ...saved.templates.filter(
      (item) => !draft.templates.some((previous) => previous.id === item.id),
    ),
  ]
  return {
    ...next,
    templates,
    activeTemplateId: next.activeTemplateId || templates[0]?.id || '',
  }
}
