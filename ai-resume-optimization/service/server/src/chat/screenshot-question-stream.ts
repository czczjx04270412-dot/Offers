import { isDeepStrictEqual } from 'node:util';
import { assertAiScreenshotQuestion, type AiConfigScreenshotQuestionInput, type AiScreenshotQuestion, type AiScreenshotQuestionResult, type AiScreenshotStreamAttempt } from '@xiaochengzi/contracts/ai-scenes';
import { ProviderError } from '../providers/provider-router.js';
import type { ScreenshotStreamEvent } from './screenshot-stream.js';
import { ScreenshotQuestionFields } from './screenshot-question-fields.js';

/** Projects only complete, validated questions from one strict visual JSON object. */
export class ScreenshotQuestionStreamProjection {
  private phase: 'start' | 'key' | 'colon' | 'value' | 'separator' | 'question' | 'questionSeparator' | 'done' = 'start';
  private key = '';
  private token = '';
  private capture: 'key' | 'scalar' | 'question' | null = null;
  private escaped = false;
  private inString = false;
  private depth = 0;
  private allowEnd = true;
  private readonly seen = new Set<string>();
  private readonly questions: AiScreenshotQuestion[] = [];
  private fields: ScreenshotQuestionFields | undefined;

  constructor(private readonly attempt: AiScreenshotStreamAttempt, private readonly expected: Pick<AiConfigScreenshotQuestionInput, 'programmingLanguage' | 'answerLanguage'>,
    private readonly emit?: (event: ScreenshotStreamEvent) => void,
    private readonly fieldStreaming = false) {}

  push(chunk: string): void {
    for (const char of chunk) {
      if (this.capture) { this.captureCharacter(char); continue; }
      if (/\s/u.test(char)) continue;
      if (this.phase === 'start' && char === '{') { this.phase = 'key'; this.allowEnd = true; }
      else if (this.phase === 'key' && char === '"') this.beginCapture('key', char);
      else if (this.phase === 'key' && char === '}' && this.allowEnd) this.phase = 'done';
      else if (this.phase === 'colon' && char === ':') this.phase = 'value';
      else if (this.phase === 'value' && this.key === 'questions' && char === '[') { this.phase = 'question'; this.allowEnd = true; }
      else if (this.phase === 'value' && this.key !== 'questions' && char === '"') this.beginCapture('scalar', char);
      else if (this.phase === 'separator' && char === ',') { this.phase = 'key'; this.allowEnd = false; }
      else if (this.phase === 'separator' && char === '}') this.phase = 'done';
      else if (this.phase === 'question' && char === '{') {
        if (this.questions.length >= 10) fail();
        this.beginCapture('question', char);
      } else if (this.phase === 'question' && char === ']' && this.allowEnd) this.phase = 'separator';
      else if (this.phase === 'questionSeparator' && char === ',') { this.phase = 'question'; this.allowEnd = false; }
      else if (this.phase === 'questionSeparator' && char === ']') this.phase = 'separator';
      else fail();
    }
    this.fields?.flush();
  }

  assertConsistent(result: AiScreenshotQuestionResult): void {
    if (this.phase !== 'done' || this.capture || this.seen.size !== 3 || !this.questions.length
      || !isDeepStrictEqual(this.questions, result.questions)) fail();
  }

  private beginCapture(kind: NonNullable<ScreenshotQuestionStreamProjection['capture']>, first: string): void {
    this.capture = kind; this.token = first; this.escaped = false;
    this.inString = kind !== 'question'; this.depth = kind === 'question' ? 1 : 0;
    if (kind === 'question' && this.fieldStreaming && this.emit) {
      this.fields = new ScreenshotQuestionFields(this.attempt, this.questions.length, this.expected, this.emit);
      this.fields.push(first);
    }
  }

  private captureCharacter(char: string): void {
    this.token += char;
    if (this.capture === 'question') this.fields?.push(char);
    if (this.inString) {
      if (this.escaped) this.escaped = false;
      else if (char === '\\') this.escaped = true;
      else if (char === '"') {
        this.inString = false;
        if (this.capture !== 'question') this.completeCapture();
      }
    } else if (char === '"') this.inString = true;
    else if (char === '{' || char === '[') this.depth++;
    else if (char === '}' || char === ']') {
      this.depth--;
      if (this.depth === 0) this.completeCapture();
    }
  }

  private completeCapture(): void {
    let value: unknown;
    try { value = JSON.parse(this.token); } catch { fail(); }
    const kind = this.capture;
    this.capture = null; this.token = '';
    if (kind === 'key') {
      if (typeof value !== 'string' || !['kind', 'answerLanguage', 'questions'].includes(value) || this.seen.has(value)) fail();
      this.key = value; this.seen.add(value); this.phase = 'colon';
    } else if (kind === 'scalar') {
      if (this.key === 'kind' ? value !== 'SCREENSHOT_QUESTION' : value !== this.expected.answerLanguage) fail();
      this.phase = 'separator';
    } else {
      try { assertAiScreenshotQuestion(value, { index: this.questions.length, programmingLanguage: this.expected.programmingLanguage }); } catch { fail(); }
      this.fields?.assertConsistent(value);
      this.fields = undefined;
      this.questions.push(structuredClone(value));
      this.phase = 'questionSeparator';
      this.emit?.({ type: 'question', attempt: this.attempt, question: structuredClone(value) });
    }
  }
}

function fail(): never { throw new ProviderError('PROVIDER_MALFORMED_STREAM', 'model provider returned an invalid question stream', 503); }
