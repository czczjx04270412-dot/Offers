import type { AiProviderId } from '@xiaochengzi/contracts/ai-scenes';
import { performance } from 'node:perf_hooks';

export interface ProviderChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ProviderChatInput {
  /** Internal, content-free observations; never serialized into a provider request. */
  onStreamTiming?: (timing: ProviderStreamTiming) => void | Promise<void>;
  trackUserUsage?: boolean;
  model: string;
  messages: ProviderChatMessage[];
  responseFormat?: 'json_object';
  /** Server-owned completion policy; never serialized into an upstream request. */
  requireSuccessfulStop?: boolean;
  image?: {
    mediaType: 'image/png' | 'image/jpeg';
    data: string;
  };
  temperature?: number;
  thinking?: 'disabled';
  maxOutputTokens: number | null;
}

export interface ProviderStreamTiming {
  stage: 'PROVIDER_QUEUE' | 'PROVIDER_FETCH_START' | 'PROVIDER_HEADERS' | 'PROVIDER_FIRST_STREAM_EVENT' | 'PROVIDER_THINKING_PRESENT';
  durationMs: number;
}

export function reportProviderStreamTiming(input: ProviderChatInput, timing: ProviderStreamTiming): void {
  try {
    const reported = input.onStreamTiming?.(timing);
    if (reported) void Promise.resolve(reported).catch(() => undefined);
  } catch { /* Observations cannot change streaming, cancellation or usage. */ }
}

export interface ProviderChunk {
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number };
  id?: string;
  content: string;
}

export interface ModelProvider {
  providerId?: AiProviderId;
  stream(input: ProviderChatInput, signal: AbortSignal): AsyncIterable<ProviderChunk>;
}

export class ProviderError extends Error {
  constructor(readonly code: string, message: string, readonly statusCode = 503, readonly retryAfterSeconds?: number) {
    super(message);
    this.name = 'ProviderError';
  }
}

export class ProviderRouter {
  private readonly providers: ReadonlyMap<string, ModelProvider>;
  private readonly providerAdapters: ReadonlyMap<AiProviderId, ModelProvider>;

  constructor(providers: ReadonlyMap<string, ModelProvider> | Record<string, ModelProvider>) {
    this.providers = providers instanceof Map ? providers : new Map(Object.entries(providers));
    const providerAdapters = new Map<AiProviderId, ModelProvider>();
    for (const [registrationId, provider] of this.providers.entries()) {
      if (provider.providerId === registrationId && !providerAdapters.has(provider.providerId)) {
        providerAdapters.set(provider.providerId, provider);
      }
    }
    this.providerAdapters = providerAdapters;
  }

  get(model: string): ModelProvider | undefined {
    return this.providers.get(model);
  }

  getForTarget(model: string, providerId: AiProviderId): ModelProvider | undefined {
    const exact = this.providers.get(model);
    if (exact) return exact.providerId === undefined || exact.providerId === providerId ? exact : undefined;
    return this.providerAdapters.get(providerId);
  }
}

export async function* parseOpenAiCompatibleSse(body: ReadableStream<Uint8Array>, timing?: { input: ProviderChatInput; fetchStartedAt: number }, options: { requireSuccessfulStop?: boolean } = {}): AsyncIterable<ProviderChunk> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let completed = false;
  let successfulStop = false;
  let firstStreamEvent = false;
  let thinkingPresent = false;
  function observe(reasoning: unknown): void {
    if (!timing) return;
    if (!firstStreamEvent) {
      firstStreamEvent = true;
      reportProviderStreamTiming(timing.input, { stage: 'PROVIDER_FIRST_STREAM_EVENT', durationMs: Math.max(0, performance.now() - timing.fetchStartedAt) });
    }
    if (!thinkingPresent && typeof reasoning === 'string' && reasoning.trim().length > 0) {
      thinkingPresent = true;
      reportProviderStreamTiming(timing.input, { stage: 'PROVIDER_THINKING_PRESENT', durationMs: Math.max(0, performance.now() - timing.fetchStartedAt) });
    }
  }
  function decodeLine(line: string): { chunk?: ProviderChunk; finishReason?: string; done?: boolean } {
    if (!line.startsWith('data:')) return {};
    const data = line.slice(5).trim();
    if (!data) return {};
    if (data === '[DONE]') { observe(undefined); return { done: true }; }
    let parsed: { usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; total_tokens?: unknown }; id?: unknown; choices?: Array<{ delta?: { content?: unknown; reasoning_content?: unknown }; finish_reason?: unknown }> };
    try { parsed = JSON.parse(data) as typeof parsed; }
    catch { throw new ProviderError('PROVIDER_MALFORMED_STREAM', 'model provider returned an invalid stream', 503); }
    if (!parsed || typeof parsed !== 'object' || (parsed.choices !== undefined && !Array.isArray(parsed.choices))) {
      throw new ProviderError('PROVIDER_MALFORMED_STREAM', 'model provider returned an invalid stream', 503);
    }
    const rawUsage = parsed.usage;
    const usage = rawUsage && [rawUsage.prompt_tokens, rawUsage.completion_tokens, rawUsage.total_tokens].every((value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
      ? { inputTokens: rawUsage.prompt_tokens as number, outputTokens: rawUsage.completion_tokens as number, totalTokens: rawUsage.total_tokens as number } : undefined;
    const choice = parsed.choices?.[0];
    observe(choice?.delta?.reasoning_content);
    const content = choice?.delta?.content;
    return {
      ...(typeof content === 'string' && content.length > 0
        ? { chunk: { ...(typeof parsed.id === 'string' ? { id: parsed.id } : {}), content, ...(usage ? { usage } : {}) } } : usage ? { chunk: { content: '', usage } } : {}),
      ...(typeof choice?.finish_reason === 'string' ? { finishReason: choice.finish_reason } : {}),
    };
  }
  try {
    while (true) {
      const result = await reader.read();
      buffer += result.done ? decoder.decode() : decoder.decode(result.value, { stream: true });
      const lines = buffer.split(/\r?\n/u);
      buffer = lines.pop() ?? '';
      if (result.done && buffer) { lines.push(buffer); buffer = ''; }
      for (const line of lines) {
        const event = decodeLine(line);
        if (options.requireSuccessfulStop && successfulStop && event.chunk?.content) throw new ProviderError('PROVIDER_MALFORMED_STREAM', 'model provider emitted content after completion', 503);
        if (event.chunk) yield event.chunk;
        if (event.finishReason === 'length') throw new ProviderError('PROVIDER_OUTPUT_LIMIT', 'model provider exhausted its generation capacity', 503);
        if (options.requireSuccessfulStop && event.finishReason !== undefined && event.finishReason !== 'stop') {
          throw new ProviderError('PROVIDER_MALFORMED_STREAM', 'model provider did not finish successfully', 503);
        }
        if (event.finishReason === 'stop') successfulStop = true;
        if (event.done) {
          if (options.requireSuccessfulStop && !successfulStop) throw new ProviderError('PROVIDER_MALFORMED_STREAM', 'model provider omitted successful completion', 503);
          completed = true; return;
        }
      }
      if (result.done) {
        if (options.requireSuccessfulStop && !successfulStop) throw new ProviderError('PROVIDER_MALFORMED_STREAM', 'model provider stream ended before successful completion', 503);
        completed = true; break;
      }
    }
  } finally {
    if (!completed) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
