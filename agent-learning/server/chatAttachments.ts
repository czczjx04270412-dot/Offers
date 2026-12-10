import { HumanMessage } from '@langchain/core/messages'
import { z } from 'zod'
import { isCurrentGptModel } from './utils/aiProvider'

const name = z.string().trim().min(1).max(180).regex(/^[^\u0000-\u001f\u007f]+$/)
const jpeg = z.string().max(900_000)
  .regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/)
  .refine(value => {
    const bytes = Buffer.from(value.slice('data:image/jpeg;base64,'.length), 'base64')
    return bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9
  })

export const chatAttachmentsSchema = z.array(z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('document'), name, text: z.string().trim().min(1).max(24_000) }).strict(),
  z.object({ kind: z.literal('image'), name, dataUrl: jpeg }).strict(),
])).max(4)

export type ChatAttachment = z.infer<typeof chatAttachmentsSchema>[number]
export type ChatAttachmentSummary = Pick<ChatAttachment, 'kind' | 'name'>

export function imageInputSupport(modelName: string): boolean | undefined {
  const model = modelName.toLowerCase().split('/').at(-1)?.split(':', 1)[0] ?? ''
  if (/^(?:deepseek-v4-pro|qwen-plus)(?:-|$)/.test(model)) return false
  if (isCurrentGptModel(model) || /^(?:claude-|gemini-\d|deepseek-(?:v4(?:\.1)?-)?flash)/.test(model)
    || /^(?:qwen4-max|qwen3\.7-plus|qwen3\.8-(?:flash|max))(?:-|$)/.test(model)
    || /(?:^|[-_.])(?:vision|vl|omni)(?:[-_.]|$)/.test(model)) return true
  return undefined
}

export function attachmentMessage(content: string, attachments: ChatAttachment[] = [], includeImages = true) {
  if (!attachments.length) return new HumanMessage(content)
  const blocks = attachments.flatMap((attachment): Array<
    { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
  > => attachment.kind === 'document'
    ? [{ type: 'text', text: `文档附件 ${JSON.stringify(attachment.name)}\n${attachment.text}` }]
    : [{ type: 'text', text: `图片附件 ${JSON.stringify(attachment.name)}${includeImages ? '' : '（本轮未提供原图）'}` },
      ...(includeImages ? [{ type: 'image_url' as const, image_url: { url: attachment.dataUrl } }] : [])])
  return new HumanMessage({ content: [{ type: 'text', text: content }, ...blocks] })
}
