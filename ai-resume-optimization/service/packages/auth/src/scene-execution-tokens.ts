import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isAiProviderId, isAiScene, isAiSceneMode, isAiScreenshotMode, type AiProviderId, type AiScene, type AiSceneMode } from '@xiaochengzi/contracts/ai-scenes';

export const SCENE_EXECUTION_TOKEN_TTL_SECONDS = 60;
export type SceneExecutionAuthorizationKind = 'USAGE_SESSION' | 'PREPARATION' | 'OFFLINE_TASK' | 'ACCOUNT_DAILY_FREE' | 'ADMIN_TEST';

export interface AccountSceneIdentity {
  userId: string;
  accountSessionId: string;
  accountSessionTokenVersion: number;
  bindingId: string;
  bindingVersion: number;
  accountDeviceId: string;
}
export function isAccountSceneIdentity(value: unknown): value is AccountSceneIdentity {
  if (!isRecord(value)) return false;
  return Object.keys(value).length === 6 && isUuid(value.userId) && isUuid(value.accountSessionId)
    && isPositiveInteger(value.accountSessionTokenVersion) && isUuid(value.bindingId)
    && isPositiveInteger(value.bindingVersion) && isUuid(value.accountDeviceId);
}

export interface SceneExecutionModelTarget {
  modelId: string;
  provider: AiProviderId;
  /** null delegates generation capacity to the configured provider. */
  maxOutputTokens: number | null;
}

export interface SceneExecutionTokenClaims {
  accountIdentity?: AccountSceneIdentity;
  subjectId: string;
  authorizationKind: SceneExecutionAuthorizationKind;
  clientSessionId?: string;
  deviceId?: string;
  tokenVersion?: number;
  configId: string;
  configReleaseVersion: number;
  scene: AiScene;
  mode: AiSceneMode;
  modelPolicyVersion: number;
  skillReleaseVersion: number;
  primaryModel: SceneExecutionModelTarget;
  backupModel: SceneExecutionModelTarget | null;
  usageSessionId?: string;
  optimizationTaskId?: string;
  optimizationAttemptId?: string;
  sourceSnapshotHash?: string;
  resourceIds?: string[];
  issuedAt: string;
  expiresAt: string;
}

export interface SceneExecutionTokenInput {
  accountIdentity?: AccountSceneIdentity;
  subjectId: string;
  authorizationKind: SceneExecutionAuthorizationKind;
  clientSessionId?: string;
  deviceId?: string;
  tokenVersion?: number;
  configId: string;
  configReleaseVersion: number;
  scene: AiScene;
  mode: AiSceneMode;
  modelPolicyVersion: number;
  skillReleaseVersion: number;
  primaryModel: SceneExecutionModelTarget;
  backupModel: SceneExecutionModelTarget | null;
  usageSessionId?: string;
  optimizationTaskId?: string;
  optimizationAttemptId?: string;
  sourceSnapshotHash?: string;
  resourceIds?: readonly string[];
  issuedAt?: Date;
  expiresAt?: Date;
  tokenId?: string;
  providerApiKey?: never;
}

export class SceneExecutionTokenSigner {
  private readonly now: () => Date;

  constructor(private readonly options: { secret: string | Buffer; now?: () => Date }) {
    if (Buffer.byteLength(options.secret) < 32) throw new Error('scene execution token secret must be at least 32 bytes');
    this.now = options.now ?? (() => new Date());
  }

  issue(input: SceneExecutionTokenInput): { token: string; claims: SceneExecutionTokenClaims } {
    if (Object.hasOwn(input, 'providerApiKey')) throw new SceneExecutionTokenError('provider credentials are not valid scene token claims');
    assertAuthorizationCombination(input);
    const issuedAt = input.issuedAt ?? this.now();
    const expiresAt = input.expiresAt ?? new Date(issuedAt.getTime() + SCENE_EXECUTION_TOKEN_TTL_SECONDS * 1000);
    const issuedAtSeconds = epochSeconds(issuedAt);
    const expiresAtSeconds = epochSeconds(expiresAt);
    if (expiresAtSeconds <= issuedAtSeconds || expiresAtSeconds > issuedAtSeconds + SCENE_EXECUTION_TOKEN_TTL_SECONDS) throw new SceneExecutionTokenError('invalid scene token lifetime');
    const claims: SceneExecutionTokenClaims = {
      ...(input.accountIdentity ? { accountIdentity: { ...input.accountIdentity } } : {}),
      subjectId: input.subjectId,
      authorizationKind: input.authorizationKind,
      ...(input.clientSessionId ? { clientSessionId: input.clientSessionId } : {}),
      ...(input.deviceId ? { deviceId: input.deviceId } : {}),
      ...(input.tokenVersion !== undefined ? { tokenVersion: input.tokenVersion } : {}),
      configId: input.configId,
      configReleaseVersion: input.configReleaseVersion,
      scene: input.scene,
      mode: input.mode,
      modelPolicyVersion: input.modelPolicyVersion,
      skillReleaseVersion: input.skillReleaseVersion,
      primaryModel: { ...input.primaryModel },
      backupModel: input.backupModel ? { ...input.backupModel } : null,
      ...(input.usageSessionId ? { usageSessionId: input.usageSessionId } : {}),
      ...(input.optimizationTaskId ? { optimizationTaskId: input.optimizationTaskId } : {}),
      ...(input.optimizationAttemptId ? { optimizationAttemptId: input.optimizationAttemptId } : {}),
      ...(input.sourceSnapshotHash ? { sourceSnapshotHash: input.sourceSnapshotHash } : {}),
      ...(input.resourceIds ? { resourceIds: [...input.resourceIds] } : {}),
      issuedAt: new Date(issuedAtSeconds * 1000).toISOString(),
      expiresAt: new Date(expiresAtSeconds * 1000).toISOString(),
    };
    const payload = {
      ...(claims.accountIdentity ? { aci: claims.accountIdentity } : {}),
      typ: 'ai-scene', sub: claims.subjectId, auth: claims.authorizationKind,
      ...(claims.clientSessionId ? { csid: claims.clientSessionId } : {}),
      ...(claims.deviceId ? { did: claims.deviceId } : {}),
      ...(claims.tokenVersion !== undefined ? { ver: claims.tokenVersion } : {}),
      cid: claims.configId, crv: claims.configReleaseVersion,
      scene: claims.scene, mode: claims.mode, mpv: claims.modelPolicyVersion, srv: claims.skillReleaseVersion,
      pm: compactModelTarget(claims.primaryModel), bm: claims.backupModel ? compactModelTarget(claims.backupModel) : null,
      ...(claims.usageSessionId ? { uid: claims.usageSessionId } : {}),
      ...(claims.optimizationTaskId ? { otid: claims.optimizationTaskId } : {}),
      ...(claims.optimizationAttemptId ? { oaid: claims.optimizationAttemptId } : {}),
      ...(claims.sourceSnapshotHash ? { osh: claims.sourceSnapshotHash } : {}),
      ...(claims.resourceIds ? { rid: claims.resourceIds } : {}),
      iat: issuedAtSeconds, exp: expiresAtSeconds, jti: input.tokenId ?? randomBytes(16).toString('base64url'),
    };
    const header = encodeJson({ alg: 'HS256', typ: 'JWT' });
    const encodedPayload = encodeJson(payload);
    const unsigned = `${header}.${encodedPayload}`;
    return { token: `${unsigned}.${sign(unsigned, this.options.secret)}`, claims };
  }

  verify(token: string): SceneExecutionTokenClaims {
    if (typeof token !== 'string') throw invalidToken();
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some((part) => part.length === 0)) throw invalidToken();
    const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
    let header: unknown;
    let payload: unknown;
    try { header = decodeJson(headerPart); payload = decodeJson(payloadPart); } catch { throw invalidToken(); }
    if (!isRecord(header) || header.alg !== 'HS256' || header.typ !== 'JWT' || !isRecord(payload) || payload.typ !== 'ai-scene') throw invalidToken();
    const expected = Buffer.from(sign(`${headerPart}.${payloadPart}`, this.options.secret), 'base64url');
    const actual = Buffer.from(signaturePart, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw invalidToken();
    if (!isSafeId(payload.sub) || !isAuthorizationKind(payload.auth) || !isUuid(payload.cid) || !isPositiveInteger(payload.crv) || !isAiScene(payload.scene) || !isMode(payload.mode)
      || !isPositiveInteger(payload.mpv) || !isPositiveInteger(payload.srv) || !isNonNegativeInteger(payload.iat) || !isPositiveInteger(payload.exp)
      || !isCompactModelTarget(payload.pm) || (payload.bm !== null && !isCompactModelTarget(payload.bm))
      || (payload.csid !== undefined && !isSafeId(payload.csid)) || (payload.did !== undefined && !isSafeId(payload.did))
      || (payload.ver !== undefined && !isPositiveInteger(payload.ver))
      || (payload.uid !== undefined && !isSafeId(payload.uid))
      || (payload.otid !== undefined && !isUuid(payload.otid)) || (payload.oaid !== undefined && !isUuid(payload.oaid))
      || (payload.osh !== undefined && !isSnapshotHash(payload.osh))
      || !isResourceIds(payload.rid)) throw invalidToken();
    if (payload.aci !== undefined && !isAccountSceneIdentity(payload.aci)) throw invalidToken();
    const claims: SceneExecutionTokenClaims = {
      ...(isAccountSceneIdentity(payload.aci) ? { accountIdentity: payload.aci } : {}),
      subjectId: payload.sub,
      authorizationKind: payload.auth,
      ...(typeof payload.csid === 'string' ? { clientSessionId: payload.csid } : {}),
      ...(typeof payload.did === 'string' ? { deviceId: payload.did } : {}),
      ...(typeof payload.ver === 'number' ? { tokenVersion: payload.ver } : {}),
      configId: payload.cid,
      configReleaseVersion: payload.crv,
      scene: payload.scene,
      mode: payload.mode,
      modelPolicyVersion: payload.mpv,
      skillReleaseVersion: payload.srv,
      primaryModel: expandModelTarget(payload.pm),
      backupModel: payload.bm === null ? null : expandModelTarget(payload.bm),
      ...(typeof payload.uid === 'string' ? { usageSessionId: payload.uid } : {}),
      ...(typeof payload.otid === 'string' ? { optimizationTaskId: payload.otid } : {}),
      ...(typeof payload.oaid === 'string' ? { optimizationAttemptId: payload.oaid } : {}),
      ...(typeof payload.osh === 'string' ? { sourceSnapshotHash: payload.osh } : {}),
      ...(Array.isArray(payload.rid) ? { resourceIds: [...payload.rid] as string[] } : {}),
      issuedAt: new Date(payload.iat * 1000).toISOString(),
      expiresAt: new Date(payload.exp * 1000).toISOString(),
    };
    assertAuthorizationCombination(claims);
    const nowSeconds = Math.floor(this.now().getTime() / 1000);
    if (payload.exp <= nowSeconds) throw new SceneExecutionTokenError('scene execution token expired');
    if (payload.iat > nowSeconds + 30 || payload.exp <= payload.iat || payload.exp > payload.iat + SCENE_EXECUTION_TOKEN_TTL_SECONDS) throw invalidToken();
    return claims;
  }
}

export class SceneExecutionTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SceneExecutionTokenError';
  }
}

function assertAuthorizationCombination(input: Pick<SceneExecutionTokenInput, 'accountIdentity' | 'subjectId' | 'authorizationKind' | 'clientSessionId' | 'deviceId' | 'tokenVersion' | 'configId' | 'configReleaseVersion' | 'scene' | 'mode' | 'modelPolicyVersion' | 'skillReleaseVersion' | 'primaryModel' | 'backupModel' | 'usageSessionId' | 'optimizationTaskId' | 'optimizationAttemptId' | 'sourceSnapshotHash' | 'resourceIds'>): void {
  if (!isSafeId(input.subjectId) || !isAuthorizationKind(input.authorizationKind) || !isAiScene(input.scene) || !isMode(input.mode)
    || !isUuid(input.configId) || !isPositiveInteger(input.configReleaseVersion)
    || !isPositiveInteger(input.modelPolicyVersion) || !isPositiveInteger(input.skillReleaseVersion)) throw invalidToken();
  if (!isModelTarget(input.primaryModel) || (input.backupModel !== null && !isModelTarget(input.backupModel))
    || input.primaryModel.modelId === input.backupModel?.modelId || !isResourceIds(input.resourceIds)) throw invalidToken();
  if (isAiScreenshotMode(input.mode) && (input.scene !== 'REALTIME_ANSWER' || input.authorizationKind === 'OFFLINE_TASK')) throw invalidToken();
  if (input.mode === 'TEXT' && (input.scene === 'REALTIME_ANSWER' || input.scene === 'REALTIME_ANSWER_NON_CHINESE') && input.authorizationKind === 'OFFLINE_TASK') throw invalidToken();
  if (input.authorizationKind === 'USAGE_SESSION') {
    if (!isSafeId(input.usageSessionId) || input.optimizationTaskId !== undefined || input.optimizationAttemptId !== undefined || (input.scene !== 'REALTIME_ANSWER' && input.scene !== 'REALTIME_ANSWER_NON_CHINESE' && input.scene !== 'RESUME_ANALYSIS')) throw invalidToken();
  } else if (input.usageSessionId !== undefined) throw invalidToken();
  if (input.authorizationKind === 'PREPARATION' && (input.scene !== 'RESUME_ANALYSIS' || input.mode !== 'TEXT')) throw invalidToken();
  if (input.authorizationKind === 'ACCOUNT_DAILY_FREE') {
    if (!isAccountSceneIdentity(input.accountIdentity) || input.subjectId !== input.accountIdentity.userId
      || input.scene !== 'RESUME_OPTIMIZATION' || input.mode !== 'TEXT'
      || input.clientSessionId !== undefined || input.deviceId !== undefined || input.tokenVersion !== undefined
      || input.usageSessionId !== undefined || input.resourceIds !== undefined
      || !isUuid(input.optimizationTaskId) || !isUuid(input.optimizationAttemptId) || !isSnapshotHash(input.sourceSnapshotHash)) throw invalidToken();
    return;
  }
  if (input.accountIdentity !== undefined) throw invalidToken();
  if (input.authorizationKind === 'OFFLINE_TASK') {
    if ((input.scene !== 'RESUME_OPTIMIZATION' && input.scene !== 'INTERVIEW_REVIEW') || !isUuid(input.optimizationTaskId) || !isUuid(input.optimizationAttemptId) || !isSnapshotHash(input.sourceSnapshotHash)) throw invalidToken();
  } else {
    if (input.optimizationTaskId !== undefined || input.optimizationAttemptId !== undefined) throw invalidToken();
    if (input.sourceSnapshotHash !== undefined
      && (input.authorizationKind !== 'ADMIN_TEST' || (input.scene !== 'RESUME_OPTIMIZATION' && input.scene !== 'INTERVIEW_REVIEW')
        || typeof input.sourceSnapshotHash !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(input.sourceSnapshotHash))) throw invalidToken();
  }
  if (input.resourceIds !== undefined && input.authorizationKind !== 'OFFLINE_TASK') throw invalidToken();
  const clientIdentityValid = isSafeId(input.clientSessionId) && isSafeId(input.deviceId) && isPositiveInteger(input.tokenVersion);
  if (input.authorizationKind === 'ADMIN_TEST') {
    if (input.clientSessionId !== undefined || input.deviceId !== undefined || input.tokenVersion !== undefined) throw invalidToken();
  } else if (!clientIdentityValid) throw invalidToken();
}

function epochSeconds(value: Date): number {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new SceneExecutionTokenError('invalid scene token lifetime');
  return Math.floor(value.getTime() / 1000);
}

function isAuthorizationKind(value: unknown): value is SceneExecutionAuthorizationKind { return value === 'USAGE_SESSION' || value === 'PREPARATION' || value === 'OFFLINE_TASK' || value === 'ACCOUNT_DAILY_FREE' || value === 'ADMIN_TEST'; }
function isMode(value: unknown): value is AiSceneMode { return isAiSceneMode(value); }
function isPositiveInteger(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0; }
function isNonNegativeInteger(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
function isSafeId(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(value); }
function isModelTarget(value: unknown): value is SceneExecutionModelTarget {
  return isRecord(value) && Object.keys(value).every((key) => ['modelId', 'provider', 'maxOutputTokens'].includes(key))
    && isSafeId(value.modelId) && isAiProviderId(value.provider)
    && (value.maxOutputTokens === null || (isPositiveInteger(value.maxOutputTokens) && value.maxOutputTokens <= 100_000));
}
function isCompactModelTarget(value: unknown): value is { id: string; p: AiProviderId; t: number | null } {
  return isRecord(value) && Object.keys(value).length === 3 && isSafeId(value.id) && isAiProviderId(value.p)
    && (value.t === null || (isPositiveInteger(value.t) && value.t <= 100_000));
}
function compactModelTarget(value: SceneExecutionModelTarget) { return { id: value.modelId, p: value.provider, t: value.maxOutputTokens }; }
function expandModelTarget(value: { id: string; p: AiProviderId; t: number | null }): SceneExecutionModelTarget { return { modelId: value.id, provider: value.p, maxOutputTokens: value.t }; }
function isResourceIds(value: unknown): value is string[] | undefined {
  return value === undefined || (Array.isArray(value) && value.length <= 20 && value.every(isUuid) && new Set(value).size === value.length);
}
function isSnapshotHash(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 128 && [...value].every((character) => character.charCodeAt(0) >= 32);
}
function isUuid(value: unknown): value is string { return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value); }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function invalidToken(): SceneExecutionTokenError { return new SceneExecutionTokenError('invalid scene execution token'); }
function encodeJson(value: unknown): string { return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url'); }
function decodeJson(value: string): unknown { return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown; }
function sign(value: string, secret: string | Buffer): string { return createHmac('sha256', secret).update(value, 'utf8').digest('base64url'); }
