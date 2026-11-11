import { randomUUID } from 'node:crypto';
import { GatewayAccessTokenError, type AiTaskType, type GatewayTokenClaims, type GatewayTokenSigner } from '@xiaochengzi/auth/gateway-tokens';
import type { NoContentLogger } from '../safety/no-content-logging.js';
import { ProviderError, ProviderRouter, type ModelProvider, type ProviderChatInput, type ProviderChunk } from '../providers/provider-router.js';
import { GatewayRateLimiterError, MemoryGatewayRateLimiter, type GatewayRateLimiter } from '../rate-limiter.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  taskType: AiTaskType;
  model: string;
  messages: ChatMessage[];
  stream: true;
  clientRequestId: string;
  temperature?: number;
}

export interface ChatStreamCommand extends ChatRequest {
  token: string;
  requestId: string;
  signal?: AbortSignal;
  ip?: string;
}

export interface ChatDeltaFrame {
  type: 'delta';
  id: string;
  content: string;
  requestId: string;
}

export interface ChatServiceOptions {
  tokenSigner: GatewayTokenSigner;
  providers: ProviderRouter | ReadonlyMap<string, ModelProvider> | Record<string, ModelProvider>;
  logger?: NoContentLogger;
  now?: () => Date;
  firstTokenTimeoutMs?: number;
  idleTimeoutMs?: number;
  totalTimeoutMs?: number;
  maxRequestsPerWindow?: number;
  windowMs?: number;
  circuitFailureThreshold?: number;
  circuitResetMs?: number;
  rateLimiter?: GatewayRateLimiter;
  authorization?: GatewayStreamAuthorizationPort;
  requireDynamicAuthorization?: boolean;
  dynamicAuthorizationPollMs?: number;
}

export interface GatewayStreamAuthorizationPort {
  begin(claims: GatewayTokenClaims, leaseId: string, leaseUntil: Date, token?: string): Promise<void>;
  assertAuthorized(claims: GatewayTokenClaims, token?: string): Promise<void>;
  finish(claims: GatewayTokenClaims, leaseId: string, token?: string): Promise<void>;
}

interface CircuitState { failures: number; openedAt: number | null }

export class ChatService {
  private readonly now: () => Date;
  private readonly router: ProviderRouter;
  private readonly firstTokenTimeoutMs: number;
  private readonly idleTimeoutMs: number;
  private readonly totalTimeoutMs: number;
  private readonly maxRequestsPerWindow: number;
  private readonly windowMs: number;
  private readonly circuitFailureThreshold: number;
  private readonly circuitResetMs: number;
  private readonly dynamicAuthorizationPollMs: number;
  private readonly circuits = new Map<string, CircuitState>();
  private readonly activeRequests = new Set<string>();
  private readonly rateLimiter: GatewayRateLimiter;

  constructor(private readonly options: ChatServiceOptions) {
    this.now = options.now ?? (() => new Date());
    this.router = options.providers instanceof ProviderRouter ? options.providers : new ProviderRouter(options.providers);
    this.firstTokenTimeoutMs = options.firstTokenTimeoutMs ?? Number.MAX_SAFE_INTEGER;
    this.idleTimeoutMs = options.idleTimeoutMs ?? Number.MAX_SAFE_INTEGER;
    this.totalTimeoutMs = options.totalTimeoutMs ?? Number.MAX_SAFE_INTEGER;
    this.maxRequestsPerWindow = options.maxRequestsPerWindow ?? 20;
    this.windowMs = options.windowMs ?? 60_000;
    this.circuitFailureThreshold = options.circuitFailureThreshold ?? 3;
    this.circuitResetMs = options.circuitResetMs ?? 30_000;
    this.dynamicAuthorizationPollMs = Math.max(1, options.dynamicAuthorizationPollMs ?? 250);
    this.rateLimiter = options.rateLimiter ?? new MemoryGatewayRateLimiter({ now: () => this.now().getTime() });
    if (options.requireDynamicAuthorization && !options.authorization) throw new Error('dynamic stream authorization is required');
  }

  async *stream(command: ChatStreamCommand): AsyncIterable<ChatDeltaFrame> {
    const startedAt = this.now().getTime();
    let claims: GatewayTokenClaims;
    try {
      claims = this.options.tokenSigner.verify(command.token);
    } catch (error) {
      if (error instanceof GatewayAccessTokenError) throw new ChatGatewayError('AUTH_REQUIRED', 'gateway authentication required', 401);
      throw error;
    }
    if (!claims.allowedModels.includes(command.model)) throw new ChatGatewayError('MODEL_NOT_ALLOWED', 'model is outside the gateway token scope', 403);
    if (command.taskType !== claims.taskType) throw new ChatGatewayError('TASK_TYPE_NOT_ALLOWED', 'task type is outside the gateway token scope', 403);
    const requestKey = `${claims.licenseId}:${claims.usageSessionId}:${command.clientRequestId}`;
    if (this.activeRequests.has(requestKey)) throw new ChatGatewayError('REQUEST_IN_PROGRESS', 'another request with this clientRequestId is already running', 409);
    try {
      if (!await this.allowRate(claims, command.model, command.ip ?? 'unknown')) throw new ChatGatewayError('RATE_LIMITED', 'gateway rate limit exceeded', 429, 1);
    } catch (error) {
      if (error instanceof ChatGatewayError) throw error;
      if (error instanceof GatewayRateLimiterError) throw new ChatGatewayError('DEPENDENCY_UNAVAILABLE', 'gateway rate limiter is unavailable', 503);
      throw error;
    }
    if (command.signal?.aborted) throw new ChatGatewayError('CLIENT_CANCELLED', 'client cancelled the request', 499);
    if (this.activeRequests.has(requestKey)) throw new ChatGatewayError('REQUEST_IN_PROGRESS', 'another request with this clientRequestId is already running', 409);
    const provider = this.router.get(command.model);
    if (!provider) throw new ChatGatewayError('PROVIDER_UNAVAILABLE', 'model provider is unavailable', 503);
    this.assertCircuitClosed(command.model);
    this.activeRequests.add(requestKey);
    const controller = new AbortController();
    const unlink = linkAbort(command.signal, controller);
    let iterator: AsyncIterator<ProviderChunk> | undefined;
    let emitted = false;
    let authorizationBegan = false;
    const leaseId = randomUUID();
    const streamId = `chat-${leaseId}`;
    const signedStreamDeadline = Date.parse(claims.streamDeadlineAt);
    const totalDeadline = Math.min(startedAt + claims.taskPolicy.totalTimeoutSeconds * 1000, signedStreamDeadline);
    const firstTokenTimeoutMs = Math.min(claims.taskPolicy.firstTokenTimeoutSeconds * 1000, this.firstTokenTimeoutMs);
    const idleTimeoutMs = Math.min(claims.taskPolicy.idleTimeoutSeconds * 1000, this.idleTimeoutMs);
    try {
      if (!Number.isFinite(signedStreamDeadline) || totalDeadline <= startedAt) throw new ChatGatewayError('USAGE_CONTINUATION_HARD_LIMIT', 'usage continuation reached its hard limit', 409);
      if (this.options.authorization) {
        await this.options.authorization.begin(claims, leaseId, new Date(totalDeadline), command.token);
        authorizationBegan = true;
      }
      iterator = provider.stream({ ...toProviderInput(command, claims.taskPolicy.maxOutputTokens), trackUserUsage: true }, controller.signal)[Symbol.asyncIterator]();
      while (true) {
        await this.assertDynamicAuthorization(claims, command.token);
        const remaining = Math.min(totalDeadline, startedAt + this.totalTimeoutMs) - this.now().getTime();
        if (remaining <= 0) { controller.abort(); throw deadlineError(this.now().getTime(), signedStreamDeadline); }
        const timeout = Math.min(emitted ? idleTimeoutMs : firstTokenTimeoutMs, remaining);
        const result = await nextWithAuthorizationMonitor(iterator, timeout, () => {
          controller.abort();
          return new ChatGatewayError(emitted ? 'PROVIDER_IDLE_TIMEOUT' : 'PROVIDER_TIMEOUT', 'model provider timed out', 503);
        }, this.options.authorization ? () => this.assertDynamicAuthorization(claims, command.token) : undefined, this.dynamicAuthorizationPollMs, controller);
        if (command.signal?.aborted) throw new ChatGatewayError('CLIENT_CANCELLED', 'client cancelled the request', 499);
        if (this.now().getTime() >= Math.min(totalDeadline, startedAt + this.totalTimeoutMs)) {
          controller.abort();
          throw deadlineError(this.now().getTime(), signedStreamDeadline);
        }
        if (result.done) break;
        await this.assertDynamicAuthorization(claims, command.token);
        const chunk = result.value;
        if (!chunk || typeof chunk.content !== 'string' || chunk.content.length === 0) continue;
        if (chunk.content.length > 30_000) throw new ProviderError('PROVIDER_MALFORMED_STREAM', 'model provider returned an oversized chunk', 503);
        emitted = true;
        yield { type: 'delta', id: streamId, content: chunk.content, requestId: command.requestId };
      }
      this.recordCircuitSuccess(command.model);
      this.options.logger?.info('AI_REQUEST_COMPLETED', { requestId: command.requestId, licenseId: claims.licenseId, deviceId: claims.deviceId, usageSessionId: claims.usageSessionId, model: command.model, provider: provider.providerId ?? 'deepseek', status: 'SUCCEEDED', latencyMs: this.now().getTime() - startedAt });
    } catch (error) {
      if (command.signal?.aborted) throw new ChatGatewayError('CLIENT_CANCELLED', 'client cancelled the request', 499);
      if (error instanceof ChatGatewayError) {
        if (isProviderFailure(error.code)) this.recordCircuitFailure(command.model);
        throw error;
      }
      if (isGatewayAuthorizationError(error)) {
        controller.abort();
        throw new ChatGatewayError(error.code, 'stream authorization is no longer valid', error.statusCode);
      }
      if (error instanceof ProviderError) {
        this.recordCircuitFailure(command.model);
        if (error.code === 'PROVIDER_RATE_LIMITED') throw new ChatGatewayError('PROVIDER_RATE_LIMITED', 'model provider rate limit reached', 429, error.retryAfterSeconds ?? 5);
        if (error.code === 'PROVIDER_CANCELLED' && !command.signal?.aborted) throw new ChatGatewayError('PROVIDER_TIMEOUT', 'model provider timed out', 503);
        throw new ChatGatewayError(safeProviderCode(error.code), safeProviderMessage(error.code), 503);
      }
      this.recordCircuitFailure(command.model);
      throw new ChatGatewayError('PROVIDER_UNAVAILABLE', 'model provider is unavailable', 503);
    } finally {
      unlink();
      try {
        if (controller.signal.aborted && iterator?.return) await iterator.return();
      } finally {
        this.activeRequests.delete(requestKey);
        if (authorizationBegan) await this.options.authorization?.finish(claims, leaseId, command.token).catch(() => undefined);
      }
    }
  }

  private async allowRate(claims: GatewayTokenClaims, model: string, ip: string): Promise<boolean> {
    const keys = [`license:${claims.licenseId}`, `device:${claims.deviceId}`, `model:${model}`, `ip:${ip}`];
    return this.rateLimiter.allow(keys, this.maxRequestsPerWindow, this.windowMs);
  }

  private async assertDynamicAuthorization(claims: GatewayTokenClaims, token: string): Promise<void> {
    if (this.options.authorization) await this.options.authorization.assertAuthorized(claims, token);
  }

  private assertCircuitClosed(model: string): void {
    const state = this.circuits.get(model);
    if (!state?.openedAt) return;
    if (this.now().getTime() - state.openedAt >= this.circuitResetMs) { state.openedAt = null; state.failures = 0; return; }
    throw new ChatGatewayError('PROVIDER_CIRCUIT_OPEN', 'model provider is temporarily unavailable', 503, 5);
  }

  private recordCircuitFailure(model: string): void {
    const state = this.circuits.get(model) ?? { failures: 0, openedAt: null };
    state.failures += 1;
    if (state.failures >= this.circuitFailureThreshold) state.openedAt = this.now().getTime();
    this.circuits.set(model, state);
  }

  private recordCircuitSuccess(model: string): void {
    this.circuits.set(model, { failures: 0, openedAt: null });
  }
}

function isProviderFailure(code: string): boolean {
  return code === 'PROVIDER_TIMEOUT' || code === 'PROVIDER_IDLE_TIMEOUT' || code === 'PROVIDER_UNAVAILABLE' || code === 'PROVIDER_MALFORMED_STREAM' || code === 'PROVIDER_RATE_LIMITED';
}

function safeProviderCode(code: string): 'PROVIDER_UNAVAILABLE' | 'PROVIDER_MALFORMED_STREAM' | 'PROVIDER_CANCELLED' | 'PROVIDER_OUTPUT_LIMIT' {
  if (code === 'PROVIDER_OUTPUT_LIMIT') return code;
  if (code === 'PROVIDER_MALFORMED_STREAM') return code;
  if (code === 'PROVIDER_CANCELLED') return code;
  return 'PROVIDER_UNAVAILABLE';
}

function safeProviderMessage(code: string): string {
  if (code === 'PROVIDER_OUTPUT_LIMIT') return 'model provider exhausted its generation capacity';
  if (code === 'PROVIDER_MALFORMED_STREAM') return 'model provider returned an invalid stream';
  if (code === 'PROVIDER_CANCELLED') return 'provider request cancelled';
  return 'model provider is unavailable';
}

export class ChatGatewayError extends Error {
  constructor(readonly code: string, message: string, readonly statusCode: number, readonly retryAfterSeconds?: number) {
    super(message);
    this.name = 'ChatGatewayError';
  }
}

export class GatewayStreamAuthorizationError extends Error {
  constructor(readonly code: string, readonly statusCode: number) {
    super('stream authorization denied');
    this.name = 'GatewayStreamAuthorizationError';
  }
}

function toProviderInput(command: ChatRequest, maxOutputTokens: number | null): ProviderChatInput {
  return { model: command.model, messages: command.messages, maxOutputTokens, ...(command.temperature === undefined ? {} : { temperature: command.temperature }) };
}

function deadlineError(now: number, signedStreamDeadline: number): ChatGatewayError {
  return now >= signedStreamDeadline
    ? new ChatGatewayError('USAGE_CONTINUATION_HARD_LIMIT', 'usage continuation reached its hard limit', 409)
    : new ChatGatewayError('PROVIDER_TIMEOUT', 'model provider timed out', 503);
}

function isGatewayAuthorizationError(error: unknown): error is { code: string; statusCode: number } {
  if (error instanceof GatewayStreamAuthorizationError) return true;
  return error instanceof Error && error.name === 'UsageGatewayStreamAuthorizationError'
    && typeof (error as { code?: unknown }).code === 'string'
    && typeof (error as { statusCode?: unknown }).statusCode === 'number';
}

function linkAbort(source: AbortSignal | undefined, target: AbortController): () => void {
  if (!source) return () => undefined;
  if (source.aborted) target.abort();
  const onAbort = () => target.abort();
  source.addEventListener('abort', onAbort, { once: true });
  return () => source.removeEventListener('abort', onAbort);
}

async function nextWithAuthorizationMonitor<T>(iterator: AsyncIterator<T>, timeoutMs: number, onTimeout: () => Error, assertAuthorized: (() => Promise<void>) | undefined, pollMs: number, controller: AbortController): Promise<IteratorResult<T>> {
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  let authorizationTimer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  const authorizationFailure = new Promise<IteratorResult<T>>((_resolve, reject) => {
    if (!assertAuthorized) return;
    const poll = () => {
      authorizationTimer = setTimeout(async () => {
        try {
          await assertAuthorized();
          if (!settled) poll();
        } catch (error) {
          if (settled) return;
          reject(error);
          controller.abort();
        }
      }, pollMs);
    };
    poll();
  });
  try {
    return await Promise.race([
      iterator.next(),
      new Promise<IteratorResult<T>>((_, reject) => { timeoutTimer = setTimeout(() => reject(onTimeout()), Math.max(1, timeoutMs)); }),
      authorizationFailure,
    ]);
  } finally {
    settled = true;
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (authorizationTimer) clearTimeout(authorizationTimer);
  }
}
