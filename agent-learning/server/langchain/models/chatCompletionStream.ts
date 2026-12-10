import { APIError } from 'openai/error'
import type { Response } from 'openai/_shims/index'
import { _iterSSEMessages, Stream } from 'openai/streaming'

// ChatOpenAI's chunk iterator cannot see [DONE]: the SDK consumes it alongside
// the SSE framing. Validate completion here, then let ChatOpenAI handle deltas,
// usage and tool calls with its usual conversion and callbacks.
export class ChatCompletionStream<Item> extends Stream<Item> {
  static override fromSSEResponse<Item>(response: Response, controller: AbortController): Stream<Item> {
    async function* chunks() {
      let finishedChoice = false
      let readToEnd = false
      try {
        for await (const { event, data } of _iterSSEMessages(response, controller)) {
          if (data.trim() === '[DONE]') return
          const payload = JSON.parse(data)
          if (event === 'error' || payload?.error) throw new APIError(undefined, payload?.error, payload?.message, undefined)
          if (event !== null && event !== 'message') {
            yield { event, data: payload } as Item
            continue
          }
          const reason = payload?.choices?.[0]?.finish_reason
          if (typeof reason === 'string' && reason.length > 0) finishedChoice = true
          yield payload as Item
        }
        readToEnd = true
        if (!finishedChoice) throw new Error('模型回复中断：没有收到完成标记。')
      } finally {
        // Release an open connection on [DONE], caller cancellation or a parse error.
        if (!readToEnd) controller.abort()
      }
    }
    return new Stream(chunks, controller)
  }
}
