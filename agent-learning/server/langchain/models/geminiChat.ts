import { ChatOpenAI } from '@langchain/openai'
import { AIMessage, isAIMessage, type BaseMessage } from '@langchain/core/messages'
import type { CallbackManagerForLLMRun } from '@langchain/core/callbacks/manager'

type GoogleToolCall = { id?: string; extra_content?: { google?: { thought_signature?: string } } }

function preserveToolSignatures(messages: BaseMessage[]) {
  return messages.map(message => {
    if (!isAIMessage(message) || !message.tool_calls?.length || !Array.isArray(message.additional_kwargs.tool_calls)) return message
    const rawCalls: GoogleToolCall[] = message.additional_kwargs.tool_calls
    if (!rawCalls.some(call => call?.extra_content?.google?.thought_signature)) return message

    // ChatOpenAI drops provider fields when serializing normalized tool calls.
    // Pass the raw format on the outbound copy, leaving the agent's messages intact.
    const outbound = new AIMessage({ content: message.content, name: message.name, tool_calls: [] })
    outbound.additional_kwargs = {
      ...message.additional_kwargs,
      tool_calls: message.tool_calls.map(call => {
        const extra = rawCalls.find(raw => raw?.id === call.id)?.extra_content
        return { id: call.id ?? '', type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) },
          ...(extra && { extra_content: extra }) }
      }),
    }
    return outbound
  })
}

export class GeminiChat extends ChatOpenAI {
  override _generate(messages: BaseMessage[], options: this['ParsedCallOptions'], runManager?: CallbackManagerForLLMRun) {
    return super._generate(preserveToolSignatures(messages), options, runManager)
  }

  override _streamResponseChunks(messages: BaseMessage[], options: this['ParsedCallOptions'], runManager?: CallbackManagerForLLMRun) {
    return super._streamResponseChunks(preserveToolSignatures(messages), options, runManager)
  }
}
