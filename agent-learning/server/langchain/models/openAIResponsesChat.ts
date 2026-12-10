import OpenAI from 'openai'
import type { ResponseInput, ResponseInputContent, ResponseOutputItem, Tool } from 'openai/resources/responses/responses'
import { ChatOpenAI } from '@langchain/openai'
import type { CallbackManagerForLLMRun } from '@langchain/core/callbacks/manager'
import { AIMessageChunk, isToolMessage, type BaseMessage } from '@langchain/core/messages'
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs'

function responseInput(messages: BaseMessage[]): ResponseInput {
  return messages.flatMap((message): ResponseInput => {
    if (isToolMessage(message)) return [{ type: 'function_call_output', call_id: message.tool_call_id, output: String(message.content) }]
    if (message._getType() === 'ai' && Array.isArray(message.additional_kwargs.responseOutput)) {
      return message.additional_kwargs.responseOutput as ResponseInput
    }
    const role = message._getType() === 'system' ? 'developer' : message._getType() === 'ai' ? 'assistant' : 'user'
    if (role === 'user' && typeof message.content !== 'string') {
      const content = message.content.flatMap<ResponseInputContent>(part => {
        if (part.type === 'text' && typeof part.text === 'string') return [{ type: 'input_text', text: part.text }]
        if (part.type === 'image_url') {
          const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url
          if (url) return [{ type: 'input_image', image_url: url, detail: 'auto' }]
        }
        return []
      })
      return [{ role, content }]
    }
    const content = typeof message.content === 'string' ? message.content
      : message.content.flatMap(part => part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('')
    return [{ role, content }]
  })
}

type Settings = { apiKey: string; baseUrl: string; modelName: string; maxTokens?: number; effort: 'low' | 'high' }

// Use the existing ChatOpenAI tool binding to convert Zod schemas. The Responses
// wire format keeps the original output items so subsequent tool calls retain them.
export class OpenAIResponsesChat extends ChatOpenAI {
  private readonly responses: OpenAI['responses']

  constructor(private readonly settings: Settings) {
    super({ apiKey: settings.apiKey, model: settings.modelName, streaming: true })
    this.responses = new OpenAI({ apiKey: settings.apiKey, baseURL: settings.baseUrl, maxRetries: 0 }).responses
  }

  override async *_streamResponseChunks(messages: BaseMessage[], options: this['ParsedCallOptions'], runManager?: CallbackManagerForLLMRun): AsyncGenerator<ChatGenerationChunk> {
    const tools: Tool[] = (this.invocationParams(options).tools ?? []).map(tool => ({ type: 'function',
      name: tool.function.name, description: tool.function.description,
      parameters: tool.function.parameters ?? {}, strict: tool.function.strict ?? false }))
    const stream = await this.responses.create({ model: this.settings.modelName, input: responseInput(messages),
      store: false, stream: true, include: ['reasoning.encrypted_content'], reasoning: { effort: this.settings.effort },
      ...(tools.length && { tools }), ...(this.settings.maxTokens && { max_output_tokens: this.settings.maxTokens }) }, { signal: options.signal })
    let output: ResponseOutputItem[] | undefined
    for await (const event of stream) {
      if (event.type === 'response.output_text.delta') {
        const chunk = new ChatGenerationChunk({ text: event.delta, message: new AIMessageChunk({ content: event.delta }) })
        yield chunk
        await runManager?.handleLLMNewToken(chunk.text, undefined, undefined, undefined, undefined, { chunk })
      } else if (event.type === 'response.completed') {
        output = event.response.output
      } else if (event.type === 'response.failed' || event.type === 'response.incomplete' || event.type === 'error') {
        throw new Error('OpenAI 模型未能完成回复。')
      }
    }
    if (!output) throw new Error('OpenAI 回复中断。')
    const toolCalls = output.filter(item => item.type === 'function_call')
    const chunk = new ChatGenerationChunk({ text: '', message: new AIMessageChunk({ content: '',
      additional_kwargs: { responseOutput: output }, tool_call_chunks: toolCalls.map((call, index) => ({
        type: 'tool_call_chunk', name: call.name, args: call.arguments, id: call.call_id, index,
      })) }) })
    yield chunk
    await runManager?.handleLLMNewToken(chunk.text, undefined, undefined, undefined, undefined, { chunk })
  }

  override async _generate(messages: BaseMessage[], options: this['ParsedCallOptions'], runManager?: CallbackManagerForLLMRun): Promise<ChatResult> {
    let result: ChatGenerationChunk | undefined
    for await (const chunk of this._streamResponseChunks(messages, options, runManager)) result = result ? result.concat(chunk) : chunk
    return { generations: result ? [result] : [] }
  }
}
