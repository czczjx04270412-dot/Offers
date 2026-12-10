import { ChatAnthropic } from '@langchain/anthropic'
import { Stream } from '@anthropic-ai/sdk/streaming'

// The native SDK yields message_stop, but the LangChain message converter skips
// it. Check the raw event stream before the regular text/tool conversion.
export class AnthropicMessagesChat extends ChatAnthropic {
  protected override async createStreamWithRetry(...args: Parameters<ChatAnthropic['createStreamWithRetry']>) {
    const source = await super.createStreamWithRetry(...args)
    async function* checkedEvents() {
      for await (const event of source) {
        yield event
        if (event.type === 'message_stop') return
      }
      source.controller.signal.throwIfAborted()
      throw new Error('Claude 回复中断：没有收到 message_stop。')
    }
    return new Stream(checkedEvents, source.controller)
  }
}
