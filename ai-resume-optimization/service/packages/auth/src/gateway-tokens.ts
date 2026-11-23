import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const GATEWAY_TOKEN_TTL_SECONDS = 60;

export type AiTaskType = 'REALTIME_ANSWER' | 'RESUME_ANALYSIS';

export interface AiTaskPolicy {
  taskType: AiTaskType;
  maxOutputTokens: number | null;
  firstTokenTimeoutSeconds: number;
  idleTimeoutSeconds: number;
  totalTimeoutSeconds: number;
}

export const AI_TASK_POLICIES: Readonly<Record<AiTaskType, Readonly<AiTaskPolicy>>> = Object.freeze({
  REALTIME_ANSWER: Object.freeze({ taskType: 'REALTIME_ANSWER', maxOutputTokens: null, firstTokenTimeoutSeconds: 15, idleTimeoutSeconds: 30, totalTimeoutSeconds: 120 }),
  RESUME_ANALYSIS: Object.freeze({ taskType: 'RESUME_ANALYSIS', maxOutputTokens: null, firstTokenTimeoutSeconds: 30, idleTimeoutSeconds: 45, totalTimeoutSeconds: 300 }),
});

export interface GatewayTokenClaims {
  sessionId: string;
  licenseId: string;
  deviceId: string;
  usageSessionId: string;
  tokenVersion: number;
  allowedModels: string[];
  taskType: AiTaskType;
  taskPolicy: AiTaskPolicy;
  streamDeadlineAt: string;
  issuedAt: string;
  expiresAt: string;
}

export interface GatewayTokenInput {
  sessionId: string;
  licenseId: string;
  deviceId: string;
  usageSessionId: string;
  tokenVersion: number;
  allowedModels: string[];
  taskType: AiTaskType;
  streamDeadlineAt: Date;
  expiresAt?: Date;
  issuedAt?: Date;
  tokenId?: string;
  providerApiKey?: never;
}

export interface GatewayTokenSignerOptions {
  secret: string | Buffer;
  now?: () => Date;
}

export class GatewayTokenSigner {
  private readonly now: () => Date;

  constructor(private readonly options: GatewayTokenSignerOptions) {
    if (Buffer.byteLength(options.secret) < 32) throw new Error('gateway token secret must be at least 32 bytes');
    this.now = options.now ?? (() => new Date());
  }

  issue(input: GatewayTokenInput): { token: string; claims: GatewayTokenClaims } {
    if (Object.prototype.hasOwnProperty.call(input, 'providerApiKey')) throw new GatewayAccessTokenError('provider credentials are not valid gateway token claims');
    const issuedAt = input.issuedAt ?? this.now();
    const expiresAt = input.expiresAt ?? new Date(issuedAt.getTime() + GATEWAY_TOKEN_TTL_SECONDS * 1000);
    if (!isValidDate(issuedAt) || !isValidDate(expiresAt)) throw new GatewayAccessTokenError('invalid token lifetime');
    const issuedAtSeconds = Math.floor(issuedAt.getTime() / 1000);
    const expiresAtSeconds = Math.floor(expiresAt.getTime() / 1000);
    if (expiresAtSeconds <= issuedAtSeconds || expiresAtSeconds > issuedAtSeconds + GATEWAY_TOKEN_TTL_SECONDS) throw new GatewayAccessTokenError('gateway token lifetime exceeds sixty seconds');
    if (![input.sessionId, input.licenseId, input.deviceId, input.usageSessionId].every(isSafeIdentifier) || !Number.isSafeInteger(input.tokenVersion) || input.tokenVersion < 1) throw new GatewayAccessTokenError('invalid token claims');
    const allowedModels = normalizeModelsForIssue(input.allowedModels);
    if (allowedModels.length === 0) throw new GatewayAccessTokenError('gateway token model scope is empty');
    if (!isAiTaskType(input.taskType) || !isValidDate(input.streamDeadlineAt)) throw new GatewayAccessTokenError('invalid gateway task policy');
    const streamDeadlineSeconds = Math.floor(input.streamDeadlineAt.getTime() / 1000);
    if (streamDeadlineSeconds <= issuedAtSeconds || expiresAtSeconds > streamDeadlineSeconds) throw new GatewayAccessTokenError('invalid stream deadline');
    const taskPolicy = { ...AI_TASK_POLICIES[input.taskType] };

    const claims = {
      sessionId: input.sessionId,
      licenseId: input.licenseId,
      deviceId: input.deviceId,
      usageSessionId: input.usageSessionId,
      tokenVersion: input.tokenVersion,
      allowedModels,
      taskType: input.taskType,
      taskPolicy,
      streamDeadlineAt: new Date(streamDeadlineSeconds * 1000).toISOString(),
      issuedAt: new Date(issuedAtSeconds * 1000).toISOString(),
      expiresAt: new Date(expiresAtSeconds * 1000).toISOString(),
    } satisfies GatewayTokenClaims;
    const payload = {
      typ: 'ai-gateway',
      sid: claims.sessionId,
      lid: claims.licenseId,
      did: claims.deviceId,
      uid: claims.usageSessionId,
      ver: claims.tokenVersion,
      models: claims.allowedModels,
      task: claims.taskType,
      deadline: streamDeadlineSeconds,
      iat: issuedAtSeconds,
      exp: expiresAtSeconds,
      jti: input.tokenId ?? randomBytes(16).toString('base64url'),
    };
    const header = encodeJson({ alg: 'HS256', typ: 'JWT' });
    const encodedPayload = encodeJson(payload);
    const unsigned = `${header}.${encodedPayload}`;
    return { token: `${unsigned}.${sign(unsigned, this.options.secret)}`, claims };
  }

  verify(token: string): GatewayTokenClaims {
    if (typeof token !== 'string') throw new GatewayAccessTokenError('invalid token');
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some((part) => part.length === 0)) throw new GatewayAccessTokenError('invalid token');
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    let header: unknown;
    let payload: unknown;
    try {
      header = decodeJson(encodedHeader as string);
      payload = decodeJson(encodedPayload as string);
    } catch {
      throw new GatewayAccessTokenError('invalid token');
    }
    if (!isRecord(header) || header.alg !== 'HS256' || header.typ !== 'JWT' || !isRecord(payload) || payload.typ !== 'ai-gateway') throw new GatewayAccessTokenError('invalid token');
    const expected = Buffer.from(sign(`${encodedHeader}.${encodedPayload}`, this.options.secret), 'base64url');
    const actual = Buffer.from(encodedSignature as string, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new GatewayAccessTokenError('invalid token signature');
    if (!isSafeIdentifier(payload.sid) || !isSafeIdentifier(payload.lid) || !isSafeIdentifier(payload.did) || !isSafeIdentifier(payload.uid) || !isSafePositiveInteger(payload.ver) || !isSafeNonNegativeInteger(payload.iat) || !isSafePositiveInteger(payload.exp) || !Array.isArray(payload.models) || payload.models.some((model) => !isSafeModel(model)) || !isAiTaskType(payload.task) || !isSafePositiveInteger(payload.deadline) || payload.deadline <= payload.iat) throw new GatewayAccessTokenError('invalid token claims');
    const models = normalizeModels(payload.models);
    if (models.length === 0) throw new GatewayAccessTokenError('gateway token model scope is empty');
    const nowSeconds = Math.floor(this.now().getTime() / 1000);
    if (payload.exp <= nowSeconds) throw new GatewayAccessTokenError('gateway token expired');
    if (payload.iat > nowSeconds + 30 || payload.exp <= payload.iat || payload.exp > payload.iat + GATEWAY_TOKEN_TTL_SECONDS || payload.exp > payload.deadline) throw new GatewayAccessTokenError('invalid token lifetime');
    return {
      sessionId: payload.sid,
      licenseId: payload.lid,
      deviceId: payload.did,
      usageSessionId: payload.uid,
      tokenVersion: payload.ver,
      allowedModels: models,
      taskType: payload.task,
      taskPolicy: { ...AI_TASK_POLICIES[payload.task] },
      streamDeadlineAt: new Date(payload.deadline * 1000).toISOString(),
      issuedAt: new Date(payload.iat * 1000).toISOString(),
      expiresAt: new Date(payload.exp * 1000).toISOString(),
    };
  }
}

function isAiTaskType(value: unknown): value is AiTaskType {
  return value === 'REALTIME_ANSWER' || value === 'RESUME_ANALYSIS';
}

export class GatewayAccessTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GatewayAccessTokenError';
  }
}

function normalizeModels(models: unknown): string[] {
  if (!Array.isArray(models)) return [];
  return [...new Set(models.filter(isSafeModel))];
}

function normalizeModelsForIssue(models: unknown): string[] {
  if (!Array.isArray(models) || models.length === 0 || models.some((model) => !isSafeModel(model))) return [];
  return [...new Set(models)];
}

function isSafeModel(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 100 && /^[A-Za-z0-9._:-]+$/.test(value);
}

function isSafeIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && /^[A-Za-z0-9._:-]+$/.test(value);
}

function sign(value: string, secret: string | Buffer): string {
  return createHmac('sha256', secret).update(value, 'utf8').digest('base64url');
}

function encodeJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function decodeJson(value: string): unknown {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSafePositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isSafeNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isValidDate(value: Date): boolean {
  return value instanceof Date && Number.isFinite(value.getTime());
}
