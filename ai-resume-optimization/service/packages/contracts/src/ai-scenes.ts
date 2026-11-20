import { AI_SCREENSHOT_QUESTION_MIN_CLIENT_VERSION, AI_SCREENSHOT_QUESTION_MIN_PROTOCOL_VERSION, assertAiScreenshotQuestionResult, hasScreenshotImageSignature, isAiAnswerLanguage, isAiScreenshotQuestionHint, type AiAnswerLanguage, type AiConfigScreenshotQuestionInput, type AiScreenshotQuestionResult } from './screenshot-question.js';
export * from './screenshot-question.js';

export const AI_SCENES = [
  'RESUME_ANALYSIS',
  'REALTIME_ANSWER',
  'RESUME_OPTIMIZATION',
  'MOCK_INTERVIEW',
  'INTERVIEW_REVIEW',
  'AI_TUTOR',
] as const;

// Preserve the legacy six-scene policy carrier; independent configs have an additive scene.
export const AI_CONFIG_SCENES = [...AI_SCENES, 'REALTIME_ANSWER_NON_CHINESE'] as const;
export type AiScene = (typeof AI_CONFIG_SCENES)[number];
export type LegacyAiTaskType = 'REALTIME_ANSWER' | 'RESUME_ANALYSIS';
export type AiSceneMode = 'TEXT' | 'SCREENSHOT_ALGORITHM' | 'SCREENSHOT_QUESTION';
export type AiModelModality = 'TEXT' | 'IMAGE';
export const AI_PROVIDER_IDS = ['deepseek', 'openai', 'anthropic', 'mock', 'dashscope'] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

/** Model IDs supported by the local DeepSeek-compatible Gateway adapter. */
export const DEEPSEEK_MODEL_IDS = Object.freeze([
  'deepseek-chat',
  'deepseek-flash',
  'deepseek-v4-pro',
  'deepseek-v4-flash',
] as const);

/** Model IDs supported by the local DashScope-compatible Gateway adapter. */
export const DASHSCOPE_MODEL_IDS = Object.freeze([
  'qwen-plus',
  'qwen3.7-plus',
  'qwen3-vl-flash',
  'qwen3-vl-plus',
  // Existing local compatibility registrations remain routable.
  'qwen3.6-flash',
  'qwen-vl-plus',
] as const);

export const DASHSCOPE_VISION_MODEL_IDS = Object.freeze([
  'qwen3-vl-flash',
  'qwen3-vl-plus',
  'qwen3.6-flash',
  'qwen-vl-plus',
] as const);

export function isSupportedDeepSeekModelId(value: unknown): value is (typeof DEEPSEEK_MODEL_IDS)[number] {
  return typeof value === 'string' && (DEEPSEEK_MODEL_IDS as readonly string[]).includes(value);
}

export function isSupportedDashScopeModelId(value: unknown): value is (typeof DASHSCOPE_MODEL_IDS)[number] {
  return typeof value === 'string' && (DASHSCOPE_MODEL_IDS as readonly string[]).includes(value);
}

export function isDashScopeVisionModelId(value: unknown): value is (typeof DASHSCOPE_VISION_MODEL_IDS)[number] {
  return typeof value === 'string' && (DASHSCOPE_VISION_MODEL_IDS as readonly string[]).includes(value);
}

const AI_EXPLICIT_PROGRAMMING_LANGUAGES = [
  'PYTHON',
  'JAVASCRIPT',
  'TYPESCRIPT',
  'JAVA',
  'C',
  'CPP',
  'CSHARP',
  'GO',
  'RUST',
  'KOTLIN',
  'SWIFT',
  'PHP',
  'RUBY',
  'DART',
  'SCALA',
  'LUA',
  'PERL',
  'POWERSHELL',
  'OBJECTIVE_C',
  'R',
  'MATLAB',
  'SQL',
  'BASH',
] as const;

export const AI_PROGRAMMING_LANGUAGES = ['AUTO', ...AI_EXPLICIT_PROGRAMMING_LANGUAGES] as const;
export const AI_RECOGNIZED_PROGRAMMING_LANGUAGES = [...AI_EXPLICIT_PROGRAMMING_LANGUAGES, 'PSEUDOCODE'] as const;

export type AiProgrammingLanguage = (typeof AI_PROGRAMMING_LANGUAGES)[number];
export type AiRecognizedProgrammingLanguage = (typeof AI_RECOGNIZED_PROGRAMMING_LANGUAGES)[number];
export type AiLanguageSource = 'USER_SPECIFIED' | 'AUTO';

export interface AiScreenshotLanguageResolution {
  programmingLanguage: AiProgrammingLanguage;
  recognizedLanguage: AiRecognizedProgrammingLanguage;
  languageSource: AiLanguageSource;
}

export interface AiModelRegistration {
  modelId: string;
  provider: AiProviderId;
  enabled: boolean;
  modalities: readonly AiModelModality[];
  maxOutputTokens?: number;
}

export type AiProviderAdapterState = 'SUPPORTED' | 'UNSUPPORTED';

export type AiProviderAdapterSupport =
  | { provider: AiProviderId; state: 'SUPPORTED'; modalities: readonly [AiModelModality, ...AiModelModality[]] }
  | { provider: AiProviderId; state: 'UNSUPPORTED'; modalities: readonly [] };

export interface AiModelRegistry {
  modelConfigVersion: number | null;
  models: readonly AiModelRegistration[];
  providerAdapters: readonly AiProviderAdapterSupport[];
}

const IMPLEMENTED_AI_PROVIDER_ADAPTER_MODALITIES: Readonly<Partial<Record<AiProviderId, readonly [AiModelModality, ...AiModelModality[]]>>> = Object.freeze({
  deepseek: Object.freeze(['TEXT'] as const),
  dashscope: Object.freeze(['TEXT', 'IMAGE'] as const),
});

export interface AiModelPair {
  primaryModelId: string;
  backupModelId: string | null;
}

export interface AiConfig {
  configId: string;
  displayName: string;
  scene: AiScene;
  mode: AiSceneMode;
  enabled: boolean;
  models: AiModelPair;
  skillReleaseVersion: number | null;
}

export interface AiConfigSet {
  models: readonly AiModelRegistration[];
  configs: readonly AiConfig[];
}

export interface AiConfigUpdate {
  displayName?: string;
  enabled?: boolean;
  models?: AiModelPair;
  skillReleaseVersion?: number | null;
  expectedDraftRevision?: number;
}

export interface AiScenePolicy {
  scene: AiScene;
  enabled: boolean;
  text: AiModelPair;
  screenshot?: AiModelPair;
}

export interface AiScenePolicySet {
  models: readonly AiModelRegistration[];
  policies: readonly AiScenePolicy[];
}

export interface AiSceneMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface InterviewReviewTurn {
  role: 'HR' | 'USER' | 'AI_REFERENCE';
  content: string;
}

export interface AiConfigTextExecutionInput {
  type: 'TEXT';
  messages: AiSceneMessage[];
  interviewLanguages?: { hrLanguage: 'zh' | 'en'; userLanguage: 'zh' | 'en' };
  localSessionId?: string;
  interviewRunId?: string;
  snapshotHash?: string;
  sourceSnapshotHash?: string;
  turns?: InterviewReviewTurn[];
  regenerate?: boolean;
}

export interface AiConfigScreenshotExecutionInput {
  type: 'SCREENSHOT_ALGORITHM';
  programmingLanguage: AiProgrammingLanguage;
  image: {
    mediaType: 'image/png' | 'image/jpeg';
    data: string;
  };
  prompt?: string;
}

export interface AiConfigExecutionRequest {
  configId: string;
  clientRequestId: string;
  input: AiConfigTextExecutionInput | AiConfigScreenshotExecutionInput | AiConfigScreenshotQuestionInput;
}

export type AiSceneExecutionRequest = AiConfigExecutionRequest;

export const AI_RESUME_ANALYSIS_DIMENSIONS = [
  'ATS_COMPATIBILITY', 'RECRUITER_SCAN', 'JOB_KEYWORDS', 'EXPERIENCE_IMPACT',
  'SENIORITY_EXPRESSION', 'SKILL_COVERAGE', 'STRUCTURE_FORMATTING', 'CONTENT_CONSISTENCY',
] as const;
export const AI_RESUME_ANALYSIS_STATUSES = ['GOOD', 'NEEDS_OPTIMIZATION', 'MISSING_INFO', 'NOT_EVALUATED'] as const;
export const AI_RESUME_SUGGESTION_CATEGORIES = ['CONTENT_EXPRESSION', 'JOB_MATCH', 'FORMAT_STANDARD'] as const;
export const AI_RESUME_SUGGESTION_TARGET_FIELDS = ['TITLE', 'SUBTITLE', 'DATE_RANGE', 'LOCATION', 'BODY', 'BULLET_TEXT'] as const;
export const AI_RESUME_FACT_GAP_CATEGORIES = ['MISSING_METRIC', 'MISSING_CONTEXT', 'MISSING_DATE', 'MISSING_RESPONSIBILITY', 'OTHER'] as const;
export const AI_RESUME_SECTION_TYPES = ['SUMMARY', 'EXPERIENCE', 'EDUCATION', 'PROJECT', 'SKILLS', 'CERTIFICATION', 'OTHER'] as const;
export const AI_INTERVIEW_ANSWER_STATUSES = ['GOOD', 'NEEDS_IMPROVEMENT', 'MISSING_USER_ANSWER', 'NOT_EVALUATED'] as const;
export const AI_INTERVIEW_MISSING_MATERIALS = ['TARGET_POSITION', 'COMPANY_NAME', 'JOB_DESCRIPTION', 'RESUME'] as const;
export const AI_STRUCTURED_RESULT_MIN_PROTOCOL_VERSION = '2.21.0';

export type AiResumeAnalysisDimension = (typeof AI_RESUME_ANALYSIS_DIMENSIONS)[number];
export type AiResumeAnalysisStatus = (typeof AI_RESUME_ANALYSIS_STATUSES)[number];
export type AiResumeSuggestionCategory = (typeof AI_RESUME_SUGGESTION_CATEGORIES)[number];
export type AiResumeSuggestionTargetField = (typeof AI_RESUME_SUGGESTION_TARGET_FIELDS)[number];
export type AiResumeFactGapCategory = (typeof AI_RESUME_FACT_GAP_CATEGORIES)[number];
export type AiResumeSectionType = (typeof AI_RESUME_SECTION_TYPES)[number];
export type AiInterviewAnswerStatus = (typeof AI_INTERVIEW_ANSWER_STATUSES)[number];
export type AiInterviewMissingMaterial = (typeof AI_INTERVIEW_MISSING_MATERIALS)[number];

export function isAiSceneSupportedByProtocol(scene: AiScene, protocolVersion: string): boolean {
  const protocol = parseAiProtocolVersion(protocolVersion);
  if (!protocol) return false;
  if (scene === 'REALTIME_ANSWER_NON_CHINESE') return compareAiProtocolVersion(protocol, [2, 49, 0]) >= 0;
  if (scene !== 'RESUME_OPTIMIZATION' && scene !== 'INTERVIEW_REVIEW') return true;
  const minimum = parseAiProtocolVersion(AI_STRUCTURED_RESULT_MIN_PROTOCOL_VERSION) as readonly [number, number, number];
  return compareAiProtocolVersion(protocol, minimum) >= 0;
}

export function isAiSceneMode(value: unknown): value is AiSceneMode { return value === 'TEXT' || isAiScreenshotMode(value); }
export function isAiScreenshotMode(value: unknown): value is 'SCREENSHOT_ALGORITHM' | 'SCREENSHOT_QUESTION' { return value === 'SCREENSHOT_ALGORITHM' || value === 'SCREENSHOT_QUESTION'; }
export function aiSceneModeModality(mode: AiSceneMode): AiModelModality { return isAiScreenshotMode(mode) ? 'IMAGE' : 'TEXT'; }
export function isAiConfigSupportedByProtocol(config: { scene: AiScene; mode: AiSceneMode }, protocolVersion: string): boolean {
  const protocol = parseAiProtocolVersion(protocolVersion);
  return isAiSceneSupportedByProtocol(config.scene, protocolVersion)
    && (config.mode !== 'SCREENSHOT_QUESTION' || (protocol !== null && compareAiProtocolVersion(protocol, parseAiProtocolVersion(AI_SCREENSHOT_QUESTION_MIN_PROTOCOL_VERSION)!) >= 0));
}

/** Feature compatibility metadata; never a replacement for session/entitlement authorization. */
export function isAiConfigSupportedByClientVersion(config: { mode: AiSceneMode }, clientVersion?: string): boolean {
  if (!isAiScreenshotMode(config.mode)) return true;
  const version = parseAiProtocolVersion(clientVersion ?? '');
  const modern = version !== null && compareAiProtocolVersion(version, parseAiProtocolVersion(AI_SCREENSHOT_QUESTION_MIN_CLIENT_VERSION)!) >= 0;
  // Unreported legacy versions retain only their original algorithm contract.
  return config.mode === 'SCREENSHOT_QUESTION' ? modern : !modern;
}

export interface AiResumeAnalysisItem {
  dimension: AiResumeAnalysisDimension;
  status: AiResumeAnalysisStatus;
  summary: string;
  evidence: string[];
}
export interface AiResumeSuggestion {
  suggestionId: string;
  category: AiResumeSuggestionCategory;
  targetBlockId: string;
  targetField: AiResumeSuggestionTargetField;
  beforeText: string;
  afterText: string;
  rationale: string;
  factGap: boolean;
}
export interface AiResumeFactGap {
  factGapId: string;
  category: AiResumeFactGapCategory;
  description: string;
  relatedBlockId: string | null;
  jobFocus?: { jdQuote: string; ruleIds: string[]; question: string };
}
export interface AiResumeContact { type: 'PHONE' | 'EMAIL' | 'LOCATION' | 'LINK' | 'OTHER'; label: string | null; value: string; }
export interface AiResumeBullet { blockId: string; text: string; }
export interface AiResumeBlock {
  blockId: string;
  blockType: AiResumeSectionType;
  title: string | null;
  subtitle: string | null;
  dateRange: string | null;
  location: string | null;
  body: string | null;
  bullets: AiResumeBullet[];
}
export interface AiResumeSection { sectionId: string; sectionType: AiResumeSectionType; title: string; blocks: AiResumeBlock[]; }
export interface AiResumeDocument {
  schemaVersion: 'resume-document-v1';
  identity: { fullName: string | null; headline: string | null; contacts: AiResumeContact[] };
  sections: AiResumeSection[];
}
export interface AiTextSceneExecutionResult { kind: 'TEXT'; content: string; }
export interface AiScreenshotAlgorithmResult {
  kind: 'SCREENSHOT_ALGORITHM'; content: string; code: string; timeComplexity: string; spaceComplexity: string; edgeCases: string[];
}
/** Decoded, provisional screenshot fields; only the terminal result authorizes success. */
export type AiScreenshotStreamAttempt = 0 | 1;
export type AiScreenshotStreamField = 'code' | 'content' | 'timeComplexity' | 'spaceComplexity';
export interface AiScreenshotResetEventData { attempt: AiScreenshotStreamAttempt; }
export interface AiScreenshotDeltaEventData {
  attempt: AiScreenshotStreamAttempt; field: AiScreenshotStreamField; content: string;
}
export interface AiResumeOptimizationResult {
  kind: 'RESUME_OPTIMIZATION';
  sourceSnapshotHash: string;
  analysisItems: AiResumeAnalysisItem[];
  suggestions: AiResumeSuggestion[];
  factGaps: AiResumeFactGap[];
  resumeDocument: AiResumeDocument;
}
export interface AiInterviewQuestionReview {
  ordinal: number;
  hrQuestion: string;
  userAnswer: string | null;
  aiReferenceAnswer: string | null;
  feedback: string | null;
  improvedAnswer: string | null;
  answerStatus: AiInterviewAnswerStatus;
}
export interface AiInterviewChecklistItem { checklistId: string; action: string; rationale: string; }
export interface AiInterviewReviewResult {
  kind: 'INTERVIEW_REVIEW';
  overallFeedback: string;
  questionReviews: AiInterviewQuestionReview[];
  nextInterviewChecklist: AiInterviewChecklistItem[];
  missingMaterials: AiInterviewMissingMaterial[];
}
export type AiSceneExecutionResult = AiTextSceneExecutionResult | AiScreenshotAlgorithmResult | AiScreenshotQuestionResult | AiResumeOptimizationResult | AiInterviewReviewResult;

export interface AiSceneExecutionResponseBase<Result extends AiSceneExecutionResult> {
  requestId: string;
  clientRequestId: string;
  configId: string;
  configReleaseVersion: number;
  scene: AiScene;
  mode: AiSceneMode;
  status: 'COMPLETED' | 'PARTIAL';
  modelPolicyVersion: number;
  skillReleaseVersion: number;
  modelId: string;
  backupUsed: boolean;
  generatedAt: string;
  errorCode?: string;
  result: Result;
}
export type AiSceneExecutionResponse =
  | (AiSceneExecutionResponseBase<AiTextSceneExecutionResult> & { scene: 'RESUME_ANALYSIS' | 'REALTIME_ANSWER' | 'REALTIME_ANSWER_NON_CHINESE' | 'MOCK_INTERVIEW' | 'AI_TUTOR'; mode: 'TEXT' })
  | (AiSceneExecutionResponseBase<AiResumeOptimizationResult> & { scene: 'RESUME_OPTIMIZATION'; mode: 'TEXT' })
  | (AiSceneExecutionResponseBase<AiInterviewReviewResult> & { scene: 'INTERVIEW_REVIEW'; mode: 'TEXT'; reviewId: string; localSessionId: string; snapshotHash: string })
  | (AiSceneExecutionResponseBase<AiScreenshotAlgorithmResult> & {
    scene: 'REALTIME_ANSWER'; mode: 'SCREENSHOT_ALGORITHM'; programmingLanguage: AiProgrammingLanguage;
    recognizedLanguage: AiRecognizedProgrammingLanguage; languageSource: AiLanguageSource;
  })
  | (AiSceneExecutionResponseBase<AiScreenshotQuestionResult> & { scene: 'REALTIME_ANSWER'; mode: 'SCREENSHOT_QUESTION'; status: 'COMPLETED' });

export interface AiSceneExecutionExpectation {
  clientRequestId: string;
  configId: string;
  configReleaseVersion: number;
  scene: AiScene;
  mode: AiSceneMode;
  resultKind: AiSceneExecutionResult['kind'];
  modelPolicyVersion: number;
  skillReleaseVersion: number;
  sourceSnapshotHash?: string;
  localSessionId?: string;
  snapshotHash?: string;
  answerLanguage?: AiAnswerLanguage;
  programmingLanguage?: AiProgrammingLanguage;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SCENE_ERROR_CODE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/u;
const SHA256 = /^sha256:[0-9a-f]{64}$/u;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
const MAX_SCREENSHOT_BASE64_LENGTH = 6_990_508;
const MAX_SCREENSHOT_DECODED_BYTES = 5 * 1024 * 1024;

export function isAiScene(value: unknown): value is AiScene {
  return typeof value === 'string' && (AI_CONFIG_SCENES as readonly string[]).includes(value);
}

export function legacyTaskTypeForScene(scene: AiScene): LegacyAiTaskType | null {
  return scene === 'REALTIME_ANSWER_NON_CHINESE' ? 'REALTIME_ANSWER' : scene === 'REALTIME_ANSWER' || scene === 'RESUME_ANALYSIS' ? scene : null;
}

export function isAiProgrammingLanguage(value: unknown): value is AiProgrammingLanguage {
  return typeof value === 'string' && (AI_PROGRAMMING_LANGUAGES as readonly string[]).includes(value);
}

export function isAiProviderId(value: unknown): value is AiProviderId {
  return typeof value === 'string' && (AI_PROVIDER_IDS as readonly string[]).includes(value);
}

export function parseAiProviderDeployment(value: unknown): AiProviderId[] {
  if (typeof value !== 'string' || value.length < 1 || value.length > 256) throw invalidPolicy('invalid AI provider deployment');
  const requested = value.split(',').map((provider) => provider.trim());
  if (requested.some((provider) => !isAiProviderId(provider) || IMPLEMENTED_AI_PROVIDER_ADAPTER_MODALITIES[provider] === undefined)
    || new Set(requested).size !== requested.length) throw invalidPolicy('invalid AI provider deployment');
  const selected = new Set(requested as AiProviderId[]);
  return AI_PROVIDER_IDS.filter((provider) => selected.has(provider));
}

export function aiProviderAdapterSupportForDeployment(deployedProviders: readonly AiProviderId[]): AiProviderAdapterSupport[] {
  const selected = new Set(deployedProviders);
  if (selected.size !== deployedProviders.length
    || deployedProviders.some((provider) => !isAiProviderId(provider) || IMPLEMENTED_AI_PROVIDER_ADAPTER_MODALITIES[provider] === undefined)) {
    throw invalidPolicy('invalid AI provider deployment');
  }
  return AI_PROVIDER_IDS.map<AiProviderAdapterSupport>((provider) => {
    const modalities = IMPLEMENTED_AI_PROVIDER_ADAPTER_MODALITIES[provider];
    return selected.has(provider) && modalities
      ? { provider, state: 'SUPPORTED', modalities: [...modalities] }
      : { provider, state: 'UNSUPPORTED', modalities: [] as const };
  });
}

export function isDashScopeQwenModelId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 && /^qwen[A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)*$/u.test(value);
}

export function isAiConfigBinding(scene: AiScene, mode: AiSceneMode): boolean {
  return mode === 'TEXT' || (scene === 'REALTIME_ANSWER' && isAiScreenshotMode(mode));
}

export function assertAiConfigExecutionInput(value: unknown): asserts value is AiConfigExecutionRequest {
  if (!isRecord(value) || !hasOnlyKeys(value, ['configId', 'clientRequestId', 'input'])
    || !UUID.test(stringValue(value.configId)) || !UUID.test(stringValue(value.clientRequestId)) || !isRecord(value.input)) {
    throw new AiSceneContractError('invalid AI config execution request field');
  }
  const input = value.input;
  if (isAiScreenshotMode(input.type)) {
    const general = input.type === 'SCREENSHOT_QUESTION';
    if (general ? (!exactKeys(input, ['type', 'programmingLanguage', 'image', 'answerLanguage', 'questionType']) || !isAiAnswerLanguage(input.answerLanguage) || !isAiScreenshotQuestionHint(input.questionType))
      : !hasOnlyKeys(input, ['type', 'programmingLanguage', 'image', 'prompt'])) throw new AiSceneContractError('invalid screenshot image request field');
    if (!isAiProgrammingLanguage(input.programmingLanguage)) throw new AiSceneContractError('invalid programming language');
    const image = input.image;
    if (!isRecord(image) || !hasOnlyKeys(image, ['mediaType', 'data']) || (image.mediaType !== 'image/png' && image.mediaType !== 'image/jpeg')
      || typeof image.data !== 'string' || image.data.length < 4) {
      throw new AiSceneContractError('screenshot mode requires one PNG or JPEG image');
    }
    if (image.data.length > MAX_SCREENSHOT_BASE64_LENGTH || decodedBase64Bytes(image.data) > MAX_SCREENSHOT_DECODED_BYTES) {
      throw new AiSceneContractError('screenshot image exceeds the five MiB size limit', 'PAYLOAD_TOO_LARGE');
    }
    if (!BASE64.test(image.data)) throw new AiSceneContractError('screenshot mode requires valid base64 image data');
    if (general && !hasScreenshotImageSignature(image.mediaType, image.data)) throw new AiSceneContractError('screenshot image signature does not match media type');
    if (input.prompt !== undefined && !isBoundedText(input.prompt, 1, 4_000)) throw new AiSceneContractError('invalid screenshot prompt');
    return;
  }
  if (input.type !== 'TEXT') throw new AiSceneContractError('invalid config execution input type');
  if (!hasOnlyKeys(input, ['type', 'messages', 'interviewLanguages', 'localSessionId', 'interviewRunId', 'snapshotHash', 'sourceSnapshotHash', 'turns', 'regenerate'])) throw new AiSceneContractError('invalid text request field');
  if (input.interviewLanguages !== undefined) {
    const languages = input.interviewLanguages;
    if (!isRecord(languages) || Object.keys(languages).length !== 2 || !hasOnlyKeys(languages, ['hrLanguage', 'userLanguage'])
      || !['zh', 'en'].includes(stringValue(languages.hrLanguage)) || !['zh', 'en'].includes(stringValue(languages.userLanguage))) {
      throw new AiSceneContractError('invalid interview languages');
    }
  }
  if (!Array.isArray(input.messages) || input.messages.length < 1 || input.messages.length > 100
    || !input.messages.every(isMessage)) throw new AiSceneContractError('text mode requires valid messages');
  const hasReviewFields = ['localSessionId', 'interviewRunId', 'snapshotHash', 'turns', 'regenerate'].some((key) => input[key] !== undefined);
  if (hasReviewFields) assertInterviewReviewInput(input);
  if (input.sourceSnapshotHash !== undefined && !SHA256.test(stringValue(input.sourceSnapshotHash))) throw new AiSceneContractError('invalid sourceSnapshotHash');
  if (input.regenerate !== undefined && typeof input.regenerate !== 'boolean') throw new AiSceneContractError('invalid regenerate flag');
}

export const assertSceneExecutionInput = assertAiConfigExecutionInput;

export function assertAiSceneExecutionResponse(value: unknown): asserts value is AiSceneExecutionResponse {
  const outerKeys = [
    'requestId', 'clientRequestId', 'configId', 'configReleaseVersion', 'scene', 'mode', 'status', 'modelPolicyVersion',
    'skillReleaseVersion', 'modelId', 'backupUsed', 'programmingLanguage', 'recognizedLanguage', 'languageSource',
    'reviewId', 'localSessionId', 'snapshotHash', 'generatedAt', 'errorCode', 'result',
  ];
  if (!isRecord(value) || !hasOnlyKeys(value, outerKeys) || !UUID.test(stringValue(value.requestId))
    || !UUID.test(stringValue(value.clientRequestId)) || !UUID.test(stringValue(value.configId))
    || !positiveVersion(value.configReleaseVersion) || !isAiScene(value.scene) || !isAiSceneMode(value.mode)
    || (value.status !== 'COMPLETED' && value.status !== 'PARTIAL') || !positiveVersion(value.modelPolicyVersion)
    || !positiveVersion(value.skillReleaseVersion) || !SAFE_ID.test(stringValue(value.modelId)) || typeof value.backupUsed !== 'boolean'
    || !isIsoDateTime(value.generatedAt) || !isRecord(value.result)) throw new AiSceneContractError('invalid scene execution response');
  if (value.status === 'PARTIAL') {
    if (!SCENE_ERROR_CODE.test(stringValue(value.errorCode))) throw new AiSceneContractError('partial scene response requires errorCode');
  } else if (value.errorCode !== undefined) throw new AiSceneContractError('completed scene response cannot include errorCode');

  const result = value.result;
  if (result.kind === 'SCREENSHOT_QUESTION') {
    if (value.scene !== 'REALTIME_ANSWER' || value.mode !== 'SCREENSHOT_QUESTION' || value.status !== 'COMPLETED'
      || hasResponseFields(value, ['reviewId', 'localSessionId', 'snapshotHash', 'programmingLanguage', 'recognizedLanguage', 'languageSource'])) throw new AiSceneContractError('screenshot question result does not match scene envelope');
    assertAiScreenshotQuestionResult(result);
    return;
  }
  if (result.kind === 'TEXT') {
    if (!['RESUME_ANALYSIS', 'REALTIME_ANSWER', 'REALTIME_ANSWER_NON_CHINESE', 'MOCK_INTERVIEW', 'AI_TUTOR'].includes(value.scene) || value.mode !== 'TEXT'
      || hasResponseFields(value, ['reviewId', 'localSessionId', 'snapshotHash', 'programmingLanguage', 'recognizedLanguage', 'languageSource'])) throw new AiSceneContractError('text result does not match scene envelope');
    assertTextResult(result);
    return;
  }
  if (result.kind === 'SCREENSHOT_ALGORITHM') {
    if (value.scene !== 'REALTIME_ANSWER' || value.mode !== 'SCREENSHOT_ALGORITHM' || !isAiProgrammingLanguage(value.programmingLanguage)
      || !isRecognizedProgrammingLanguage(value.recognizedLanguage) || (value.languageSource !== 'USER_SPECIFIED' && value.languageSource !== 'AUTO')
      || hasResponseFields(value, ['reviewId', 'localSessionId', 'snapshotHash'])) throw new AiSceneContractError('screenshot result does not match scene envelope');
    if (value.programmingLanguage === 'AUTO') {
      if (value.languageSource !== 'AUTO') throw new AiSceneContractError('AUTO language source is invalid');
    } else if (value.languageSource !== 'USER_SPECIFIED' || value.recognizedLanguage !== value.programmingLanguage) {
      throw new AiSceneContractError('selected programming language was not honored');
    }
    assertScreenshotResult(result);
    return;
  }
  if (result.kind === 'RESUME_OPTIMIZATION') {
    if (value.scene !== 'RESUME_OPTIMIZATION' || value.mode !== 'TEXT'
      || hasResponseFields(value, ['reviewId', 'localSessionId', 'snapshotHash', 'programmingLanguage', 'recognizedLanguage', 'languageSource'])) throw new AiSceneContractError('resume optimization result does not match scene envelope');
    assertResumeOptimizationResult(result);
    return;
  }
  if (result.kind === 'INTERVIEW_REVIEW') {
    if (value.scene !== 'INTERVIEW_REVIEW' || value.mode !== 'TEXT' || !UUID.test(stringValue(value.reviewId))
      || !isBoundedText(value.localSessionId, 1, 128) || !SHA256.test(stringValue(value.snapshotHash))
      || hasResponseFields(value, ['programmingLanguage', 'recognizedLanguage', 'languageSource'])) throw new AiSceneContractError('interview review result does not match scene envelope');
    assertInterviewReviewResult(result);
    return;
  }
  throw new AiSceneContractError('unknown scene execution result kind');
}

export function assertAiSceneExecutionResponseMatchesExpectation(
  value: unknown,
  expected: AiSceneExecutionExpectation,
): asserts value is AiSceneExecutionResponse {
  assertAiSceneExecutionResponse(value);
  const responseRecord = value as unknown as Record<string, unknown>;
  if (!UUID.test(expected.clientRequestId) || !UUID.test(expected.configId) || !positiveVersion(expected.configReleaseVersion)
    || !isAiScene(expected.scene) || !isAiSceneMode(expected.mode)
    || !isExpectedResultBinding(expected.scene, expected.mode, expected.resultKind)
    || !positiveVersion(expected.modelPolicyVersion) || !positiveVersion(expected.skillReleaseVersion)
    || (expected.sourceSnapshotHash !== undefined && !SHA256.test(expected.sourceSnapshotHash))
    || (expected.localSessionId !== undefined && !isBoundedText(expected.localSessionId, 1, 128))
    || (expected.snapshotHash !== undefined && !SHA256.test(expected.snapshotHash))) throw new AiSceneContractError('invalid scene execution expectation');
  if (value.clientRequestId !== expected.clientRequestId || value.configId !== expected.configId
    || value.configReleaseVersion !== expected.configReleaseVersion || value.modelPolicyVersion !== expected.modelPolicyVersion
    || value.skillReleaseVersion !== expected.skillReleaseVersion) throw new AiSceneContractError('SCENE_VERSION_MISMATCH');
  if (value.scene !== expected.scene || value.mode !== expected.mode || value.result.kind !== expected.resultKind) {
    throw new AiSceneContractError('SCENE_RESULT_MISMATCH');
  }
  if (value.result.kind === 'SCREENSHOT_QUESTION') {
    if (!isAiAnswerLanguage(expected.answerLanguage) || !isAiProgrammingLanguage(expected.programmingLanguage)) throw new AiSceneContractError('invalid screenshot question expectation');
    assertAiScreenshotQuestionResult(value.result, { answerLanguage: expected.answerLanguage, programmingLanguage: expected.programmingLanguage });
  }
  if (value.result.kind === 'RESUME_OPTIMIZATION'
    && (expected.sourceSnapshotHash === undefined || value.result.sourceSnapshotHash !== expected.sourceSnapshotHash)) {
    throw new AiSceneContractError('SOURCE_SNAPSHOT_MISMATCH');
  }
  if (value.result.kind === 'INTERVIEW_REVIEW'
    && (expected.localSessionId === undefined || expected.snapshotHash === undefined
      || responseRecord.localSessionId !== expected.localSessionId || responseRecord.snapshotHash !== expected.snapshotHash)) {
    throw new AiSceneContractError('REVIEW_SNAPSHOT_MISMATCH');
  }
}

function assertTextResult(value: Record<string, unknown>): void {
  if (!exactKeys(value, ['kind', 'content']) || value.kind !== 'TEXT' || !isBoundedText(value.content, 1, 200_000)) throw new AiSceneContractError('invalid text scene result');
}

function assertScreenshotResult(value: Record<string, unknown>): void {
  if (!exactKeys(value, ['kind', 'content', 'code', 'timeComplexity', 'spaceComplexity', 'edgeCases'])
    || value.kind !== 'SCREENSHOT_ALGORITHM' || !isBoundedText(value.content, 1, 200_000) || !isBoundedText(value.code, 1, 100_000)
    || !isBoundedText(value.timeComplexity, 1, 200) || !isBoundedText(value.spaceComplexity, 1, 200)
    || !boundedTextArray(value.edgeCases, 0, 50, 2_000)) throw new AiSceneContractError('invalid screenshot algorithm result');
}

function assertResumeOptimizationResult(value: Record<string, unknown>): void {
  if (!exactKeys(value, ['kind', 'sourceSnapshotHash', 'analysisItems', 'suggestions', 'factGaps', 'resumeDocument'])
    || value.kind !== 'RESUME_OPTIMIZATION' || !SHA256.test(stringValue(value.sourceSnapshotHash))
    || !Array.isArray(value.analysisItems) || value.analysisItems.length !== AI_RESUME_ANALYSIS_DIMENSIONS.length
    || !Array.isArray(value.suggestions) || value.suggestions.length > 200 || !Array.isArray(value.factGaps) || value.factGaps.length > 100) {
    throw new AiSceneContractError('invalid resume optimization result');
  }
  const dimensions = new Set<AiResumeAnalysisDimension>();
  for (const item of value.analysisItems) {
    if (!isRecord(item) || !exactKeys(item, ['dimension', 'status', 'summary', 'evidence'])
      || !enumValue(item.dimension, AI_RESUME_ANALYSIS_DIMENSIONS) || !enumValue(item.status, AI_RESUME_ANALYSIS_STATUSES)
      || !isBoundedText(item.summary, 1, 4_000) || !boundedTextArray(item.evidence, 0, 20, 4_000) || dimensions.has(item.dimension)
      || (item.status === 'NOT_EVALUATED' ? item.evidence.length !== 0 : item.evidence.length < 1)) {
      throw new AiSceneContractError('invalid resume analysis item');
    }
    dimensions.add(item.dimension);
  }
  if (AI_RESUME_ANALYSIS_DIMENSIONS.some((dimension) => !dimensions.has(dimension))) throw new AiSceneContractError('resume analysis dimensions are incomplete');
  const targets = assertResumeDocument(value.resumeDocument);
  const relatedFactTargets = new Set<string>();
  const factGapIds = new Set<string>();
  for (const gap of value.factGaps) {
    if (!isRecord(gap) || !exactKeys(gap, ['factGapId', 'category', 'description', 'relatedBlockId', ...('jobFocus' in gap ? ['jobFocus'] : [])]) || !safeContractId(gap.factGapId)
      || factGapIds.has(gap.factGapId) || !enumValue(gap.category, AI_RESUME_FACT_GAP_CATEGORIES) || !isBoundedText(gap.description, 1, 4_000)
      || (gap.relatedBlockId !== null && (!safeContractId(gap.relatedBlockId) || !targets.has(gap.relatedBlockId)))) throw new AiSceneContractError('invalid resume fact gap');
    if ('jobFocus' in gap) {
      const focus = gap.jobFocus;
      if (!isRecord(focus) || !exactKeys(focus, ['jdQuote', 'ruleIds', 'question'])
        || !isBoundedText(focus.jdQuote, 1, 3000) || !isBoundedText(focus.question, 1, 400)
        || !Array.isArray(focus.ruleIds) || focus.ruleIds.length > 5
        || focus.ruleIds.some(id => typeof id !== 'string' || !/^(?:PM|DEV|OPS)-\d{2}$/u.test(id))) throw new AiSceneContractError('invalid resume fact gap');
    }
    factGapIds.add(gap.factGapId);
    if (typeof gap.relatedBlockId === 'string') relatedFactTargets.add(gap.relatedBlockId);
  }
  const suggestionIds = new Set<string>();
  for (const suggestion of value.suggestions) {
    const target = isRecord(suggestion) && typeof suggestion.targetBlockId === 'string' ? targets.get(suggestion.targetBlockId) : undefined;
    if (!isRecord(suggestion) || !exactKeys(suggestion, ['suggestionId', 'category', 'targetBlockId', 'targetField', 'beforeText', 'afterText', 'rationale', 'factGap'])
      || !safeContractId(suggestion.suggestionId) || suggestionIds.has(suggestion.suggestionId)
      || !enumValue(suggestion.category, AI_RESUME_SUGGESTION_CATEGORIES) || !safeContractId(suggestion.targetBlockId) || target === undefined
      || !enumValue(suggestion.targetField, AI_RESUME_SUGGESTION_TARGET_FIELDS)
      || !isBoundedText(suggestion.beforeText, 0, 30_000)
      || !isBoundedText(suggestion.afterText, suggestion.targetField === 'BODY' && suggestion.beforeText ? 0 : 1, 30_000)
      || !isBoundedText(suggestion.rationale, 1, 4_000) || typeof suggestion.factGap !== 'boolean'
      || resumeTargetText(target, suggestion.targetField) !== suggestion.beforeText
      || (suggestion.factGap && !relatedFactTargets.has(suggestion.targetBlockId))) throw new AiSceneContractError('invalid resume suggestion');
    suggestionIds.add(suggestion.suggestionId);
  }
}

type ResumeSuggestionTarget =
  | { kind: 'BLOCK'; title: string | null; subtitle: string | null; dateRange: string | null; location: string | null; body: string | null }
  | { kind: 'BULLET'; text: string };

function assertResumeDocument(value: unknown): Map<string, ResumeSuggestionTarget> {
  if (!isRecord(value) || !exactKeys(value, ['schemaVersion', 'identity', 'sections']) || value.schemaVersion !== 'resume-document-v1'
    || !isRecord(value.identity) || !exactKeys(value.identity, ['fullName', 'headline', 'contacts'])
    || !nullableText(value.identity.fullName, 200) || !nullableText(value.identity.headline, 500)
    || !Array.isArray(value.identity.contacts) || value.identity.contacts.length > 20 || !Array.isArray(value.sections) || value.sections.length > 50) {
    throw new AiSceneContractError('invalid resume document');
  }
  for (const contact of value.identity.contacts) {
    if (!isRecord(contact) || !exactKeys(contact, ['type', 'label', 'value']) || !['PHONE', 'EMAIL', 'LOCATION', 'LINK', 'OTHER'].includes(stringValue(contact.type))
      || !nullableText(contact.label, 100) || !isBoundedText(contact.value, 1, 500)) throw new AiSceneContractError('invalid resume contact');
  }
  const sectionIds = new Set<string>();
  const targets = new Map<string, ResumeSuggestionTarget>();
  for (const section of value.sections) {
    if (!isRecord(section) || !exactKeys(section, ['sectionId', 'sectionType', 'title', 'blocks']) || !safeContractId(section.sectionId)
      || sectionIds.has(section.sectionId) || !enumValue(section.sectionType, AI_RESUME_SECTION_TYPES) || !isBoundedText(section.title, 1, 200)
      || !Array.isArray(section.blocks) || section.blocks.length > 200) throw new AiSceneContractError('invalid resume section');
    sectionIds.add(section.sectionId);
    for (const block of section.blocks) {
      if (!isRecord(block) || !exactKeys(block, ['blockId', 'blockType', 'title', 'subtitle', 'dateRange', 'location', 'body', 'bullets'])
        || !safeContractId(block.blockId) || targets.has(block.blockId) || !enumValue(block.blockType, AI_RESUME_SECTION_TYPES)
        || !nullableText(block.title, 500) || !nullableText(block.subtitle, 500) || !nullableText(block.dateRange, 200)
        || !nullableText(block.location, 200) || !nullableText(block.body, 30_000) || !Array.isArray(block.bullets) || block.bullets.length > 100) {
        throw new AiSceneContractError('invalid resume block');
      }
      targets.set(block.blockId, {
        kind: 'BLOCK', title: block.title, subtitle: block.subtitle, dateRange: block.dateRange,
        location: block.location, body: block.body,
      });
      for (const bullet of block.bullets) {
        if (!isRecord(bullet) || !exactKeys(bullet, ['blockId', 'text']) || !safeContractId(bullet.blockId)
          || targets.has(bullet.blockId) || !isBoundedText(bullet.text, 1, 10_000)) throw new AiSceneContractError('invalid resume bullet');
        targets.set(bullet.blockId, { kind: 'BULLET', text: bullet.text });
      }
    }
  }
  return targets;
}

function resumeTargetText(target: ResumeSuggestionTarget, field: AiResumeSuggestionTargetField): string | null | undefined {
  if (target.kind === 'BULLET') return field === 'BULLET_TEXT' ? target.text : undefined;
  if (field === 'BULLET_TEXT') return undefined;
  const blockField = {
    TITLE: 'title', SUBTITLE: 'subtitle', DATE_RANGE: 'dateRange', LOCATION: 'location', BODY: 'body',
  } as const;
  return target[blockField[field]];
}

function isExpectedResultBinding(scene: AiScene, mode: AiSceneMode, kind: AiSceneExecutionResult['kind']): boolean {
  if (isAiScreenshotMode(mode)) return scene === 'REALTIME_ANSWER' && kind === mode;
  if (scene === 'RESUME_OPTIMIZATION') return kind === 'RESUME_OPTIMIZATION';
  if (scene === 'INTERVIEW_REVIEW') return kind === 'INTERVIEW_REVIEW';
  return kind === 'TEXT';
}

function assertInterviewReviewResult(value: Record<string, unknown>): void {
  if (!exactKeys(value, ['kind', 'overallFeedback', 'questionReviews', 'nextInterviewChecklist', 'missingMaterials'])
    || value.kind !== 'INTERVIEW_REVIEW' || !isBoundedText(value.overallFeedback, 1, 30_000)
    || !Array.isArray(value.questionReviews) || value.questionReviews.length > 500
    || !Array.isArray(value.nextInterviewChecklist) || value.nextInterviewChecklist.length > 100
    || !Array.isArray(value.missingMaterials) || value.missingMaterials.length > 4
    || new Set(value.missingMaterials).size !== value.missingMaterials.length
    || !value.missingMaterials.every((item) => enumValue(item, AI_INTERVIEW_MISSING_MATERIALS))) throw new AiSceneContractError('invalid interview review result');
  let priorOrdinal = 0;
  for (const review of value.questionReviews) {
    if (!isRecord(review) || !exactKeys(review, ['ordinal', 'hrQuestion', 'userAnswer', 'aiReferenceAnswer', 'feedback', 'improvedAnswer', 'answerStatus'])
      || !Number.isSafeInteger(review.ordinal) || Number(review.ordinal) <= priorOrdinal || Number(review.ordinal) > 10_000
      || !isBoundedText(review.hrQuestion, 1, 30_000) || !nullableText(review.userAnswer, 30_000)
      || !nullableText(review.aiReferenceAnswer, 30_000) || !nullableText(review.feedback, 30_000)
      || !nullableText(review.improvedAnswer, 30_000) || !enumValue(review.answerStatus, AI_INTERVIEW_ANSWER_STATUSES)) throw new AiSceneContractError('invalid interview question review');
    priorOrdinal = Number(review.ordinal);
    if (review.answerStatus === 'MISSING_USER_ANSWER' && (review.userAnswer !== null || review.feedback !== null || review.improvedAnswer !== null)) {
      throw new AiSceneContractError('missing user answer cannot be scored');
    }
    if ((review.answerStatus === 'GOOD' || review.answerStatus === 'NEEDS_IMPROVEMENT')
      && (!isBoundedText(review.userAnswer, 1, 30_000) || !isBoundedText(review.feedback, 1, 30_000)
        || (review.answerStatus === 'NEEDS_IMPROVEMENT' && !isBoundedText(review.improvedAnswer, 1, 30_000)))) {
      throw new AiSceneContractError('evaluated answer requires user content and feedback');
    }
    if (review.answerStatus === 'NOT_EVALUATED' && (!isBoundedText(review.userAnswer, 1, 30_000) || review.feedback !== null || review.improvedAnswer !== null)) {
      throw new AiSceneContractError('not-evaluated answer shape is invalid');
    }
  }
  const checklistIds = new Set<string>();
  for (const item of value.nextInterviewChecklist) {
    if (!isRecord(item) || !exactKeys(item, ['checklistId', 'action', 'rationale']) || !safeContractId(item.checklistId)
      || checklistIds.has(item.checklistId) || !isBoundedText(item.action, 1, 4_000) || !isBoundedText(item.rationale, 1, 4_000)) throw new AiSceneContractError('invalid interview checklist item');
    checklistIds.add(item.checklistId);
  }
}

export function validateAiConfigSet(value: unknown): AiConfigSet {
  if (!isRecord(value) || !hasOnlyKeys(value, ['models', 'configs']) || !Array.isArray(value.models) || !Array.isArray(value.configs)) throw invalidPolicy('invalid AI config set');
  const models = validateAiModelRegistrations(value.models);
  if (value.configs.length < 1 || value.configs.length > 100) throw invalidPolicy('AI configs must contain between one and one hundred items');
  const modelById = new Map(models.map((model) => [model.modelId, model]));
  const configs = value.configs.map((config) => normalizeConfig(config, modelById));
  if (new Set(configs.map((config) => config.configId)).size !== configs.length) throw invalidPolicy('configId values must be unique');
  return { models, configs };
}

export function validateAiModelRegistrations(value: unknown): AiModelRegistration[] {
  if (!Array.isArray(value)) throw invalidPolicy('model registrations must be an array');
  const models = value.map(normalizeModel);
  if (models.length < 1 || models.length > 100 || new Set(models.map((model) => model.modelId)).size !== models.length) throw invalidPolicy('model registrations must be unique');
  return models;
}

export function validateAiConfigUpdate(current: AiConfig, value: unknown): AiConfig {
  if (!isRecord(value)) throw invalidPolicy('invalid AI config update');
  if ('configId' in value || 'scene' in value || 'mode' in value) throw invalidPolicy('configId and scene/mode binding are immutable');
  if (!hasOnlyKeys(value, ['displayName', 'enabled', 'models', 'skillReleaseVersion', 'expectedDraftRevision']) || Object.keys(value).length === 0) throw invalidPolicy('invalid AI config update');
  if (value.expectedDraftRevision !== undefined && (!Number.isSafeInteger(value.expectedDraftRevision) || Number(value.expectedDraftRevision) < 1)) throw invalidPolicy('invalid draft revision');
  if (!['displayName', 'enabled', 'models', 'skillReleaseVersion'].some((key) => value[key] !== undefined)) throw invalidPolicy('AI config update requires a mutable field');
  const displayName = value.displayName === undefined ? current.displayName : normalizeDisplayName(value.displayName);
  const enabled = value.enabled === undefined ? current.enabled : value.enabled;
  if (typeof enabled !== 'boolean') throw invalidPolicy('invalid AI config update');
  const models = value.models === undefined ? { ...current.models } : normalizePairShape(value.models);
  const skillReleaseVersion = value.skillReleaseVersion === undefined ? current.skillReleaseVersion : normalizeOptionalVersion(value.skillReleaseVersion);
  return { ...current, displayName, enabled, models, skillReleaseVersion };
}

export function validateScenePolicySet(value: unknown): AiScenePolicySet {
  if (!isRecord(value) || !Array.isArray(value.models) || !Array.isArray(value.policies)) throw invalidPolicy('invalid scene policy set');
  const models = validateAiModelRegistrations(value.models);
  if (value.policies.length !== AI_SCENES.length) throw invalidPolicy('scene policies must contain all six scenes exactly once');
  const modelById = new Map(models.map((model) => [model.modelId, model]));
  const policies = value.policies.map((policy) => normalizePolicy(policy, modelById));
  if (new Set(policies.map((policy) => policy.scene)).size !== AI_SCENES.length
    || AI_SCENES.some((scene) => !policies.some((policy) => policy.scene === scene))) {
    throw invalidPolicy('scene policies must contain all six scenes exactly once');
  }
  return { models, policies };
}

export class AiSceneContractError extends Error {
  constructor(message: string, readonly reason: 'VALIDATION_ERROR' | 'PAYLOAD_TOO_LARGE' = 'VALIDATION_ERROR') {
    super(message);
    this.name = 'AiSceneContractError';
  }
}

function normalizeModel(value: unknown): AiModelRegistration {
  if (!isRecord(value) || !hasOnlyKeys(value, ['modelId', 'provider', 'enabled', 'modalities', 'maxOutputTokens'])
    || !SAFE_ID.test(stringValue(value.modelId)) || !isAiProviderId(value.provider) || typeof value.enabled !== 'boolean'
    || !Array.isArray(value.modalities) || value.modalities.length < 1 || value.modalities.length > 2
    || value.modalities.some((item) => item !== 'TEXT' && item !== 'IMAGE')
    || new Set(value.modalities).size !== value.modalities.length
    || (value.maxOutputTokens !== undefined && (!Number.isSafeInteger(value.maxOutputTokens) || Number(value.maxOutputTokens) < 1 || Number(value.maxOutputTokens) > 100_000))) {
    throw invalidPolicy('invalid model registration');
  }
  if (value.provider === 'dashscope' && !isDashScopeQwenModelId(value.modelId)) {
    throw invalidPolicy('DashScope model registration requires a Qwen modelId');
  }
  return {
    modelId: value.modelId as string,
    provider: value.provider,
    enabled: value.enabled,
    modalities: [...value.modalities] as AiModelModality[],
    ...(value.maxOutputTokens === undefined ? {} : { maxOutputTokens: value.maxOutputTokens as number }),
  };
}

function normalizeConfig(value: unknown, models: ReadonlyMap<string, AiModelRegistration>): AiConfig {
  if (!isRecord(value) || !hasOnlyKeys(value, ['configId', 'displayName', 'scene', 'mode', 'enabled', 'models', 'skillReleaseVersion'])
    || !UUID.test(stringValue(value.configId)) || !isAiScene(value.scene)
    || !isAiSceneMode(value.mode) || typeof value.enabled !== 'boolean') {
    throw invalidPolicy('invalid AI config');
  }
  if (!isAiConfigBinding(value.scene, value.mode)) throw invalidPolicy('invalid scene/mode binding');
  const pair = normalizePair(value.models, models, aiSceneModeModality(value.mode));
  return {
    configId: value.configId as string,
    displayName: normalizeDisplayName(value.displayName),
    scene: value.scene,
    mode: value.mode,
    enabled: value.enabled,
    models: pair,
    skillReleaseVersion: normalizeOptionalVersion(value.skillReleaseVersion),
  };
}

function normalizeDisplayName(value: unknown): string {
  if (!isBoundedText(value, 1, 100) || value.trim() !== value || value.trim().length === 0 || containsControlCharacter(value)) throw invalidPolicy('invalid displayName');
  return value;
}

function normalizePairShape(value: unknown): AiModelPair {
  if (!isRecord(value) || !hasOnlyKeys(value, ['primaryModelId', 'backupModelId'])
    || !SAFE_ID.test(stringValue(value.primaryModelId))
    || (value.backupModelId !== null && !SAFE_ID.test(stringValue(value.backupModelId)))) throw invalidPolicy('invalid model pair');
  if (value.primaryModelId === value.backupModelId) throw invalidPolicy('primary and backup models must be different');
  return { primaryModelId: value.primaryModelId as string, backupModelId: value.backupModelId as string | null };
}

function normalizeOptionalVersion(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) throw invalidPolicy('invalid Skill release version');
  return value;
}

function normalizePolicy(value: unknown, models: ReadonlyMap<string, AiModelRegistration>): AiScenePolicy {
  if (!isRecord(value) || !hasOnlyKeys(value, ['scene', 'enabled', 'text', 'screenshot'])
    || !isAiScene(value.scene) || typeof value.enabled !== 'boolean') throw invalidPolicy('invalid scene policy');
  const text = normalizePair(value.text, models, 'TEXT');
  if (value.scene !== 'REALTIME_ANSWER' && value.screenshot !== undefined) throw invalidPolicy('screenshot policy is only valid for realtime answer');
  const screenshot = value.screenshot === undefined ? undefined : normalizePair(value.screenshot, models, 'IMAGE');
  return { scene: value.scene, enabled: value.enabled, text, ...(screenshot ? { screenshot } : {}) };
}

function normalizePair(value: unknown, models: ReadonlyMap<string, AiModelRegistration>, modality: AiModelModality): AiModelPair {
  const pair = normalizePairShape(value);
  assertModelSupports(models, pair.primaryModelId, modality);
  if (pair.backupModelId) assertModelSupports(models, pair.backupModelId, modality);
  return pair;
}

function assertModelSupports(models: ReadonlyMap<string, AiModelRegistration>, modelId: string, modality: AiModelModality): void {
  const model = models.get(modelId);
  if (!model || !model.enabled) throw invalidPolicy('scene policy references an unavailable model');
  if (!model.modalities.includes(modality)) throw invalidPolicy(`scene model does not support ${modality.toLowerCase()} input`);
}

function assertInterviewReviewInput(value: Record<string, unknown>): void {
  if (!isBoundedText(value.localSessionId, 1, 128) || !SHA256.test(stringValue(value.snapshotHash))
    || !Array.isArray(value.turns) || value.turns.length < 1 || value.turns.length > 500
    || !value.turns.every((turn) => isRecord(turn) && hasOnlyKeys(turn, ['role', 'content'])
      && (turn.role === 'HR' || turn.role === 'USER' || turn.role === 'AI_REFERENCE') && isBoundedText(turn.content, 1, 30_000))) {
    throw new AiSceneContractError('interview review requires localSessionId, snapshotHash, and role-labelled turns');
  }
  if (value.interviewRunId !== undefined && !UUID.test(stringValue(value.interviewRunId))) throw new AiSceneContractError('invalid interviewRunId');
}

function isMessage(value: unknown): value is AiSceneMessage {
  return isRecord(value) && hasOnlyKeys(value, ['role', 'content'])
    && (value.role === 'system' || value.role === 'user' || value.role === 'assistant')
    && isBoundedText(value.content, 1, 30_000);
}

function positiveVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647;
}

function isIsoDateTime(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) && Number.isFinite(Date.parse(value));
}

function isRecognizedProgrammingLanguage(value: unknown): value is AiRecognizedProgrammingLanguage {
  return typeof value === 'string' && (AI_RECOGNIZED_PROGRAMMING_LANGUAGES as readonly string[]).includes(value);
}

function hasResponseFields(value: Record<string, unknown>, fields: readonly string[]): boolean {
  return fields.some((field) => Object.hasOwn(value, field));
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && hasOnlyKeys(value, keys);
}

function boundedTextArray(value: unknown, minimumItems: number, maximumItems: number, maximumText: number): value is string[] {
  return Array.isArray(value) && value.length >= minimumItems && value.length <= maximumItems
    && value.every((item) => isBoundedText(item, 1, maximumText));
}

function enumValue<const Values extends readonly string[]>(value: unknown, values: Values): value is Values[number] {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

function safeContractId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID.test(value);
}

function nullableText(value: unknown, maximum: number): value is string | null {
  return value === null || isBoundedText(value, 0, maximum);
}

export function parseAiProtocolVersion(value: string): readonly [number, number, number] | null {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.exec(value);
  if (!match) return null;
  const parsed = match.slice(1).map(Number);
  if (parsed.some((part) => !Number.isSafeInteger(part) || part < 0)) return null;
  return parsed as unknown as readonly [number, number, number];
}

export function compareAiProtocolVersion(left: readonly [number, number, number], right: readonly [number, number, number]): number {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return (left[index] ?? 0) - (right[index] ?? 0);
  }
  return 0;
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function isBoundedText(value: unknown, minimum: number, maximum: number): value is string {
  return typeof value === 'string' && value.length >= minimum && value.length <= maximum;
}

function containsControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const code = character.charCodeAt(0);
    return (code >= 0 && code <= 31) || code === 127;
  });
}

function decodedBase64Bytes(value: string): number {
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidPolicy(message: string): AiSceneContractError {
  return new AiSceneContractError(message);
}
