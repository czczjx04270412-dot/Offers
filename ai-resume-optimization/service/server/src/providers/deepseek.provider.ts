import { performance } from 'node:perf_hooks';
import { ProviderError, parseOpenAiCompatibleSse, reportProviderStreamTiming, type ModelProvider, type ProviderChatInput, type ProviderChunk } from './provider-router.js';
import { isSupportedDeepSeekModelId } from '@xiaochengzi/contracts/ai-scenes';

export interface DeepSeekProviderOptions {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export class DeepSeekProvider implements ModelProvider {
  readonly providerId = 'deepseek' as const;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: DeepSeekProviderOptions) {
    if (!options.apiKey || /[\r\n]/.test(options.apiKey)) throw new Error('DeepSeek API key is required');
    this.baseUrl = options.baseUrl ?? 'https://api.deepseek.com';
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async *stream(input: ProviderChatInput, signal: AbortSignal): AsyncIterable<ProviderChunk> {
    if (!isSupportedDeepSeekModelId(input.model)) {
      throw new ProviderError('PROVIDER_INPUT_UNSUPPORTED', 'DeepSeek adapter does not support the configured model', 422);
    }
    if (input.image) throw new ProviderError('PROVIDER_INPUT_UNSUPPORTED', 'DeepSeek adapter does not accept image input', 422);
    reportProviderStreamTiming(input, { stage: 'PROVIDER_QUEUE', durationMs: 0 });
    let response: Response;
    const fetchStartedAt = performance.now();
    reportProviderStreamTiming(input, { stage: 'PROVIDER_FETCH_START', durationMs: 0 });
    try {
      response = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.options.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: input.model, messages: input.messages, stream: true, stream_options: { include_usage: true }, ...(input.thinking === 'disabled' ? { thinking: { type: 'disabled' } } : {}), ...(input.maxOutputTokens === null ? {} : { max_tokens: input.maxOutputTokens }), ...(input.responseFormat ? { response_format: { type: input.responseFormat } } : {}), ...(input.temperature === undefined ? {} : { temperature: input.temperature }) }),
        signal,
      });
    } catch {
      if (signal.aborted) throw new ProviderError('PROVIDER_CANCELLED', 'provider request cancelled', 503);
      throw new ProviderError('PROVIDER_UNAVAILABLE', 'model provider is unavailable', 503);
    }
    reportProviderStreamTiming(input, { stage: 'PROVIDER_HEADERS', durationMs: Math.max(0, performance.now() - fetchStartedAt) });
    if (!response.ok) {
      if (response.status === 429) throw new ProviderError('PROVIDER_RATE_LIMITED', 'model provider rate limit reached', 429, 5);
      throw new ProviderError(response.status >= 500 ? 'PROVIDER_UNAVAILABLE' : 'PROVIDER_REJECTED', 'model provider rejected the request', 503);
    }
    if (!response.body) throw new ProviderError('PROVIDER_UNAVAILABLE', 'model provider returned no stream', 503);
    yield* parseOpenAiCompatibleSse(response.body, undefined, { requireSuccessfulStop: input.requireSuccessfulStop === true });
  }
}
