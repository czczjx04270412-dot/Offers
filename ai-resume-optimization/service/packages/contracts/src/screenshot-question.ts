import { AiSceneContractError, isAiProgrammingLanguage, AI_RECOGNIZED_PROGRAMMING_LANGUAGES, type AiProgrammingLanguage, type AiRecognizedProgrammingLanguage } from './ai-scenes.js';

export const AI_SCREENSHOT_QUESTION_MIN_PROTOCOL_VERSION = '2.51.0';
export const AI_SCREENSHOT_QUESTION_MIN_CLIENT_VERSION = '1.0.18';
export const AI_SCREENSHOT_QUESTION_CONFIG_ID = '6c28869e-bf16-4b8a-a182-30c8a80e88a3';
export const AI_SCREENSHOT_QUESTION_TYPES = ['ALGORITHM', 'VERBAL', 'QUANTITATIVE', 'REASONING', 'DATA_ANALYSIS', 'KNOWLEDGE', 'GENERAL', 'UNKNOWN'] as const;
export type AiScreenshotQuestionType = (typeof AI_SCREENSHOT_QUESTION_TYPES)[number];
export type AiScreenshotQuestionHint = Exclude<AiScreenshotQuestionType, 'UNKNOWN'> | 'AUTO';
export type AiAnswerLanguage = 'zh' | 'en';
export interface AiConfigScreenshotQuestionInput {
  type: 'SCREENSHOT_QUESTION';
  answerLanguage: AiAnswerLanguage;
  programmingLanguage: AiProgrammingLanguage;
  questionType: AiScreenshotQuestionHint;
  image: { mediaType: 'image/png' | 'image/jpeg'; data: string };
}
interface QuestionBase { questionId: string; question: string; explanation: string; }
interface AnsweredBase extends QuestionBase { status: 'ANSWERED'; answer: string; selectedOption?: string; }
export type AiScreenshotQuestion =
  | (QuestionBase & { type: AiScreenshotQuestionType; status: 'NEEDS_INFO'; missingInformation: string[] })
  | (AnsweredBase & { type: Exclude<AiScreenshotQuestionType, 'UNKNOWN' | 'ALGORITHM'> })
  | (AnsweredBase & { type: 'ALGORITHM'; programmingLanguage: AiRecognizedProgrammingLanguage; code: string; timeComplexity?: string; spaceComplexity?: string; edgeCases: string[] });
export interface AiScreenshotQuestionResult { kind: 'SCREENSHOT_QUESTION'; answerLanguage: AiAnswerLanguage; questions: AiScreenshotQuestion[]; }
export interface AiScreenshotQuestionEventData { attempt: 0 | 1; question: AiScreenshotQuestion; }
export const AI_SCREENSHOT_QUESTION_FIELD_LIMITS = {
  question: 8_000, answer: 8_000, explanation: 16_000, code: 40_000,
  selectedOption: 40, timeComplexity: 200, spaceComplexity: 200,
} as const;
export type AiScreenshotQuestionStreamField = keyof typeof AI_SCREENSHOT_QUESTION_FIELD_LIMITS;
export type AiScreenshotQuestionStartEventData = { attempt: 0 | 1; questionId: string } & (
  | { type: AiScreenshotQuestionType; status: 'NEEDS_INFO' }
  | { type: Exclude<AiScreenshotQuestionType, 'UNKNOWN' | 'ALGORITHM'>; status: 'ANSWERED' }
  | { type: 'ALGORITHM'; status: 'ANSWERED'; programmingLanguage: AiRecognizedProgrammingLanguage }
);
export interface AiScreenshotQuestionDeltaEventData {
  attempt: 0 | 1; questionId: string; field: AiScreenshotQuestionStreamField; content: string;
}

export function assertAiScreenshotQuestionStart(value: unknown): asserts value is AiScreenshotQuestionStartEventData {
  if (!record(value) || (value.attempt !== 0 && value.attempt !== 1)
    || typeof value.questionId !== 'string' || !/^q(?:[1-9]|10)$/u.test(value.questionId)
    || !(AI_SCREENSHOT_QUESTION_TYPES as readonly unknown[]).includes(value.type)
    || (value.status !== 'ANSWERED' && value.status !== 'NEEDS_INFO')
    || (value.status === 'ANSWERED' && value.type === 'UNKNOWN')) fail('invalid screenshot question start');
  const algorithm = value.type === 'ALGORITHM' && value.status === 'ANSWERED';
  if (!keys(value, ['attempt', 'questionId', 'type', 'status', ...(algorithm ? ['programmingLanguage'] : [])])
    || (algorithm && !(AI_RECOGNIZED_PROGRAMMING_LANGUAGES as readonly unknown[]).includes(value.programmingLanguage))) fail('invalid screenshot question start fields');
}

export function isAiAnswerLanguage(value: unknown): value is AiAnswerLanguage { return value === 'zh' || value === 'en'; }
export function isAiScreenshotQuestionHint(value: unknown): value is AiScreenshotQuestionHint {
  return value === 'AUTO' || (typeof value === 'string' && value !== 'UNKNOWN' && (AI_SCREENSHOT_QUESTION_TYPES as readonly string[]).includes(value));
}

/** Validates an entire object before it can be exposed as a question preview. */
export function assertAiScreenshotQuestion(value: unknown, expected?: { index?: number; programmingLanguage?: AiProgrammingLanguage }): asserts value is AiScreenshotQuestion {
  if (!record(value) || typeof value.questionId !== 'string' || !/^q(?:[1-9]|10)$/u.test(value.questionId)
    || (expected?.index !== undefined && value.questionId !== `q${expected.index + 1}`)
    || !(AI_SCREENSHOT_QUESTION_TYPES as readonly unknown[]).includes(value.type)
    || !text(value.question, 8_000) || !text(value.explanation, 16_000)) fail('invalid screenshot question');
  const common = ['questionId', 'type', 'status', 'question', 'explanation'];
  if (value.status === 'NEEDS_INFO') {
    if (!keys(value, [...common, 'missingInformation']) || !texts(value.missingInformation, 1, 10, 1_000) || codeFence(value.explanation)) fail('invalid screenshot missing information');
    return;
  }
  const answered = [...common, 'answer', ...(Object.hasOwn(value, 'selectedOption') ? ['selectedOption'] : [])];
  if (value.status !== 'ANSWERED' || value.type === 'UNKNOWN' || !text(value.answer, 8_000)
    || (Object.hasOwn(value, 'selectedOption') && !text(value.selectedOption, 40))) fail('invalid screenshot answer');
  if (value.type !== 'ALGORITHM') {
    if (!keys(value, answered) || codeFence(value.answer) || codeFence(value.explanation)) fail('non algorithm question contains unsupported fields or code fences');
    return;
  }
  const complexity = ['timeComplexity', 'spaceComplexity'].filter(key => Object.hasOwn(value, key));
  if (!keys(value, [...answered, 'programmingLanguage', 'code', 'edgeCases', ...complexity])
    || !(AI_RECOGNIZED_PROGRAMMING_LANGUAGES as readonly unknown[]).includes(value.programmingLanguage)
    || !text(value.code, 40_000) || complexity.some(key => !text(value[key], 200))
    || !texts(value.edgeCases, 0, 20, 1_000)) fail('invalid screenshot algorithm answer');
  const requested = expected?.programmingLanguage;
  if (requested !== undefined && (!isAiProgrammingLanguage(requested) || (requested !== 'AUTO' && value.programmingLanguage !== requested))) fail('selected programming language was not honored');
}

export function assertAiScreenshotQuestionResult(value: unknown, expected?: { answerLanguage?: AiAnswerLanguage; programmingLanguage?: AiProgrammingLanguage }): asserts value is AiScreenshotQuestionResult {
  if (!record(value) || !keys(value, ['kind', 'answerLanguage', 'questions']) || value.kind !== 'SCREENSHOT_QUESTION'
    || !isAiAnswerLanguage(value.answerLanguage) || (expected?.answerLanguage !== undefined && value.answerLanguage !== expected.answerLanguage)
    || !Array.isArray(value.questions) || value.questions.length < 1 || value.questions.length > 10) fail('invalid screenshot question result');
  value.questions.forEach((question, index) => assertAiScreenshotQuestion(question, { index, ...(expected?.programmingLanguage ? { programmingLanguage: expected.programmingLanguage } : {}) }));
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 1_048_576) fail('screenshot question result exceeds one MiB');
}

/** Called after strict base64, media type, and five MiB bounds have been validated. */
export function hasScreenshotImageSignature(mediaType: 'image/png' | 'image/jpeg', data: string): boolean {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const bytes: number[] = [];
  for (let i = 0; i < Math.min(data.length, 12); i += 4) {
    const bits = (alphabet.indexOf(data[i]!) << 18) | (alphabet.indexOf(data[i + 1]!) << 12) | (Math.max(0, alphabet.indexOf(data[i + 2]!)) << 6) | Math.max(0, alphabet.indexOf(data[i + 3]!));
    bytes.push((bits >>> 16) & 255);
    if (data[i + 2] !== '=') bytes.push((bits >>> 8) & 255);
    if (data[i + 3] !== '=') bytes.push(bits & 255);
  }
  const signature = mediaType === 'image/png' ? [137, 80, 78, 71, 13, 10, 26, 10] : [255, 216, 255];
  return signature.every((byte, index) => bytes[index] === byte);
}

function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function keys(value: Record<string, unknown>, expected: string[]): boolean { return Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key)); }
function text(value: unknown, max: number): value is string { return typeof value === 'string' && value.length >= 1 && value.length <= max && value.trim().length > 0; }
function codeFence(value: string): boolean { return /(?:^|[\r\n])[ \t]{0,3}(?:`{3,}|~{3,})/u.test(value); }
function texts(value: unknown, min: number, max: number, length: number): value is string[] { return Array.isArray(value) && value.length >= min && value.length <= max && value.every(item => text(item, length)); }
function fail(message: string): never { throw new AiSceneContractError(message); }
