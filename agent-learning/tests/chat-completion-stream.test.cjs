const test = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { HumanMessage } = require('@langchain/core/messages')
const { createChatModel } = require('../server/dist/langchain/models/modelFactory')
const { resolveProviderConfig } = require('../server/dist/utils/aiProvider')

const frame = (delta, finish_reason = null) => 'data: ' + JSON.stringify({
  id: 'synthetic-completion', object: 'chat.completion.chunk', created: 1, model: 'synthetic',
  choices: [{ index: 0, delta, finish_reason }],
}) + '\n\n'
const textFrame = frame({ role: 'assistant', content: '已收到一段。' })

async function upstreamModel(t, body, providerName = 'Deepseek', streaming = true) {
  const path = providerName === 'Anthropic' ? '/v1/messages' : providerName === 'OpenAI' ? '/v1/responses' : '/v1/chat/completions'
  const server = createServer((req, res) => {
    assert.equal(req.url, path)
    res.writeHead(200, { 'Content-Type': streaming ? 'text/event-stream' : 'application/json' })
    res.end(body)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const origin = `http://127.0.0.1:${server.address().port}`
  const provider = { ...resolveProviderConfig(providerName), baseUrl: origin + '/v1/chat/completions' }
  const model = createChatModel({ provider, modelName: provider.models.default, apiKey: 'synthetic-test-key', maxRetries: 0, streaming })
  // Claude's native SDK uses a separate base URL from the compatible providers.
  if (providerName === 'Anthropic') model.apiUrl = origin
  return model
}

const question = [new HumanMessage('合成问题')]
const streamOf = model => model.stream(question)

test('Chat Completions surfaces an unconfirmed EOF after delivering the partial text', async t => {
  const model = await upstreamModel(t, textFrame)
  let text = ''
  await assert.rejects(async () => {
    for await (const chunk of await streamOf(model)) text += chunk.content
  }, /中断/)
  assert.equal(text, '已收到一段。')
})

test('Chat Completions accepts finish_reason and DONE independently, including split tool-call deltas', async t => {
  const usage = 'data: {"choices":[],"usage":{"prompt_tokens":4,"completion_tokens":7,"total_tokens":11}}\n\n'
  const finish = await upstreamModel(t, textFrame + frame({}, 'stop') + usage)
  const done = await upstreamModel(t, textFrame + 'data: [DONE]\r\n\r\n')
  for (const model of [finish, done]) {
    let text = '', tokens
    for await (const chunk of await streamOf(model)) {
      text += chunk.content
      if (chunk.usage_metadata) tokens = chunk.usage_metadata.total_tokens
    }
    assert.equal(text, '已收到一段。')
    if (model === finish) assert.equal(tokens, 11)
  }
  const tool = await upstreamModel(t, frame({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":' } }] })
    + frame({ tool_calls: [{ index: 0, function: { arguments: '"value"}' } }] }, 'tool_calls'))
  let turn
  for await (const chunk of await streamOf(tool)) turn = turn ? turn.concat(chunk) : chunk
  assert.equal(turn.content, '')
  assert.equal(turn.tool_calls[0].name, 'lookup')
  assert.deepEqual(turn.tool_calls[0].args, { q: 'value' })
})

test('Gemini compatible streaming requires confirmation and preserves a signed tool-only completion', async t => {
  const truncated = await upstreamModel(t, textFrame, 'Google')
  let text = ''
  await assert.rejects(async () => {
    for await (const chunk of await streamOf(truncated)) text += chunk.content
  }, /中断/)
  assert.equal(text, '已收到一段。')

  const extra = { google: { thought_signature: 'synthetic-signature' } }
  const delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function',
    function: { name: 'lookup', arguments: '{}' }, extra_content: extra }] }
  const normal = await upstreamModel(t, frame(delta) + 'data: [DONE]\n\n', 'Google')
  let turn
  for await (const chunk of await streamOf(normal)) turn = turn ? turn.concat(chunk) : chunk
  assert.equal(turn.tool_calls[0].name, 'lookup')
  assert.deepEqual(turn.additional_kwargs.tool_calls[0].extra_content, extra)
})

const message = { id: 'msg_test', type: 'message', role: 'assistant', content: [],
  model: 'synthetic', stop_reason: null, stop_sequence: null, usage: { input_tokens: 2, output_tokens: 0 } }
const nativeEvent = (type, fields = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`
const nativeStart = nativeEvent('message_start', { message })
const closeBlock = nativeEvent('content_block_stop', { index: 0 })
const stopMessage = nativeEvent('message_stop')

test('Claude Messages requires message_stop even after a complete block and message_delta', async t => {
  const text = nativeStart + nativeEvent('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    + nativeEvent('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '部分原文' } })
  const tail = closeBlock + nativeEvent('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 4 } })
  for (const events of [text, text + tail]) {
    const truncated = await upstreamModel(t, events, 'Anthropic')
    let received = ''
    await assert.rejects(async () => {
      for await (const chunk of await streamOf(truncated)) received += chunk.content
    }, /中断/)
    assert.equal(received, '部分原文')
  }
  const normal = await upstreamModel(t, text + tail + stopMessage, 'Anthropic')
  assert.equal((await normal.invoke(question)).content, '部分原文')
})

test('Claude keeps tool JSON deltas and non-streaming Messages responses', async t => {
  const tools = nativeStart + nativeEvent('content_block_start', { index: 0, content_block: { id: 'call_1', type: 'tool_use', name: 'lookup', input: {} } })
    + nativeEvent('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"q":"value"}' } })
    + closeBlock + nativeEvent('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 6 } }) + stopMessage
  const streaming = await upstreamModel(t, tools, 'Anthropic')
  const reply = await streaming.invoke(question)
  assert.equal(reply.tool_calls[0].name, 'lookup')
  assert.deepEqual(reply.tool_calls[0].args, { q: 'value' })

  const batch = await upstreamModel(t, JSON.stringify({ ...message, content: [{ type: 'text', text: '完整原文' }], stop_reason: 'end_turn' }), 'Anthropic', false)
  assert.equal((await batch.invoke(question)).content, '完整原文')
})

test('Responses API rejects a valid delta followed by bare EOF and explicit failure separately', async t => {
  const text = 'data: {"type":"response.output_text.delta","delta":"部分原文"}\n\n'
  for (const [body, expected] of [[text, /中断/], [text + 'data: {"type":"response.failed"}\n\n', /未能完成/]]) {
    const model = await upstreamModel(t, body, 'OpenAI')
    let received = ''
    await assert.rejects(async () => {
      for await (const chunk of await streamOf(model)) received += chunk.content
    }, expected)
    assert.equal(received, '部分原文')
  }
})
