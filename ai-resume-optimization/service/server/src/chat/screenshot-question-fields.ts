import {
  AI_SCREENSHOT_QUESTION_FIELD_LIMITS, assertAiScreenshotQuestionStart,
  type AiConfigScreenshotQuestionInput, type AiScreenshotQuestion, type AiScreenshotQuestionStartEventData,
  type AiScreenshotQuestionStreamField, type AiScreenshotStreamAttempt,
} from '@xiaochengzi/contracts/ai-scenes';
import { ProviderError } from '../providers/provider-router.js';
import type { ScreenshotStreamEvent } from './screenshot-stream.js';

const escapes: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
const metadata = ['questionId', 'type', 'status', 'programmingLanguage'];
const arrays = ['edgeCases', 'missingInformation'];
const fieldNames = Object.keys(AI_SCREENSHOT_QUESTION_FIELD_LIMITS);

/** One question's preview only; the existing complete-question validator owns success. */
export class ScreenshotQuestionFields {
  private phase: 'open' | 'key' | 'colon' | 'value' | 'separator' | 'done' = 'open';
  private stringKind: 'key' | 'value' | null = null;
  private key = '';
  private text = '';
  private escaped = false;
  private unicode: string | null = null;
  private highSurrogate = '';
  private arrayDepth = 0;
  private arrayString = false;
  private arrayEscape = false;
  private allowEnd = true;
  private readonly seen = new Set<string>();
  private readonly complete = new Set<string>();
  private readonly values = new Map<string, string>();
  private readonly emitted = new Map<AiScreenshotQuestionStreamField, string>();
  private start?: AiScreenshotQuestionStartEventData;

  constructor(private readonly attempt: AiScreenshotStreamAttempt, private readonly index: number,
    private readonly expected: Pick<AiConfigScreenshotQuestionInput, 'programmingLanguage'>,
    private readonly emit: (event: ScreenshotStreamEvent) => void) {}

  push(char: string): void {
    if (this.arrayDepth) {
      if (this.arrayString) {
        if (this.arrayEscape) this.arrayEscape = false;
        else if (char === '\\') this.arrayEscape = true;
        else if (char === '"') this.arrayString = false;
      } else if (char === '"') this.arrayString = true;
      else if (char === '[' || char === '{') this.arrayDepth++;
      else if (char === ']' || char === '}') {
        if (--this.arrayDepth === 0) { this.complete.add(this.key); this.phase = 'separator'; }
      }
      return;
    }
    if (this.stringKind) {
      if (this.unicode !== null) {
        if (!/^[\da-f]$/iu.test(char)) fail();
        this.unicode += char;
        if (this.unicode.length === 4) { this.append(String.fromCharCode(parseInt(this.unicode, 16))); this.unicode = null; }
      } else if (this.escaped) {
        this.escaped = false;
        if (char === 'u') this.unicode = '';
        else if (Object.hasOwn(escapes, char)) this.append(escapes[char]!);
        else fail();
      } else if (char === '\\') this.escaped = true;
      else if (char === '"') this.endString();
      else if (char.charCodeAt(0) < 32) fail();
      else this.append(char);
      return;
    }
    if (/\s/u.test(char)) return;
    if (this.phase === 'open' && char === '{') this.phase = 'key';
    else if (this.phase === 'key' && char === '"') { this.stringKind = 'key'; this.text = ''; }
    else if (this.phase === 'key' && char === '}' && this.allowEnd) this.phase = 'done';
    else if (this.phase === 'colon' && char === ':') this.phase = 'value';
    else if (this.phase === 'value' && char === '"' && !arrays.includes(this.key)) {
      this.stringKind = 'value'; this.text = ''; this.values.set(this.key, '');
    } else if (this.phase === 'value' && char === '[' && arrays.includes(this.key)) this.arrayDepth = 1;
    else if (this.phase === 'separator' && char === ',') { this.phase = 'key'; this.allowEnd = false; }
    else if (this.phase === 'separator' && char === '}') this.phase = 'done';
    else fail();
  }

  /** Flush decoded text at each provider chunk boundary; never wait for a character quota. */
  flush(): void {
    if (!this.start) return;
    for (const field of fieldNames as AiScreenshotQuestionStreamField[]) {
      const value = this.values.get(field);
      if (value === undefined) continue;
      const before = this.emitted.get(field) ?? '';
      const content = value.slice(before.length);
      if (!content) continue;
      this.emitted.set(field, value);
      this.emit({ type: 'question.delta', attempt: this.attempt, questionId: this.start.questionId, field, content });
    }
  }

  assertConsistent(question: AiScreenshotQuestion): void {
    this.flush();
    if (this.phase !== 'done' || !this.start || this.stringKind || this.arrayDepth) fail();
    const result = question as unknown as Record<string, unknown>;
    for (const [field, text] of this.emitted) if (result[field] !== text) fail();
    for (const field of fieldNames) if (typeof result[field] === 'string' && this.emitted.get(field as AiScreenshotQuestionStreamField) !== result[field]) fail();
    for (const field of metadata) if (this.values.get(field) !== result[field]) fail();
  }

  private append(value: string): void {
    if (this.highSurrogate) { value = this.highSurrogate + value; this.highSurrogate = ''; }
    const last = value.charCodeAt(value.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) { this.highSurrogate = value.slice(-1); value = value.slice(0, -1); }
    this.text += value;
    const limit = this.stringKind === 'key' ? 128 : AI_SCREENSHOT_QUESTION_FIELD_LIMITS[this.key as AiScreenshotQuestionStreamField] ?? 128;
    if (this.text.length + this.highSurrogate.length > limit) fail();
    if (this.stringKind === 'value') this.values.set(this.key, this.text);
  }

  private endString(): void {
    // JSON permits a lone surrogate; JSON.stringify on the SSE frame preserves it safely.
    this.text += this.highSurrogate; this.highSurrogate = '';
    if (this.stringKind === 'key') {
      this.key = this.text;
      if (this.seen.has(this.key) || ![...metadata, ...arrays, ...fieldNames].includes(this.key)) fail();
      this.seen.add(this.key); this.checkAllowed(); this.phase = 'colon';
    } else {
      this.values.set(this.key, this.text); this.complete.add(this.key);
      this.maybeStart(); this.phase = 'separator';
    }
    this.stringKind = null; this.text = ''; this.flush();
  }

  private maybeStart(): void {
    if (this.start || !['questionId', 'type', 'status'].every(key => this.complete.has(key))) return;
    const type = this.values.get('type'); const status = this.values.get('status');
    const algorithm = type === 'ALGORITHM' && status === 'ANSWERED';
    if (algorithm && !this.complete.has('programmingLanguage')) return;
    const data: unknown = { attempt: this.attempt, questionId: this.values.get('questionId'), type, status,
      ...(algorithm ? { programmingLanguage: this.values.get('programmingLanguage') } : {}) };
    try { assertAiScreenshotQuestionStart(data); } catch { fail(); }
    if (data.questionId !== `q${this.index + 1}`
      || (data.type === 'ALGORITHM' && data.status === 'ANSWERED' && this.expected.programmingLanguage !== 'AUTO'
        && data.programmingLanguage !== this.expected.programmingLanguage)) fail();
    this.start = data; this.checkAllowed();
    this.emit({ type: 'question.start', attempt: this.attempt, data: structuredClone(data) });
  }

  private checkAllowed(): void {
    if (!this.start) return;
    const allowed = ['questionId', 'type', 'status', 'question', 'explanation'];
    if (this.start.status === 'NEEDS_INFO') allowed.push('missingInformation');
    else {
      allowed.push('answer', 'selectedOption');
      if (this.start.type === 'ALGORITHM') allowed.push('programmingLanguage', 'code', 'edgeCases', 'timeComplexity', 'spaceComplexity');
    }
    if ([...this.seen].some(key => !allowed.includes(key))) fail();
  }
}

function fail(): never { throw new ProviderError('PROVIDER_MALFORMED_STREAM', 'model provider returned invalid question fields', 503); }
