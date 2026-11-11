import type { AiScreenshotStreamField, AiScreenshotStreamAttempt, AiScreenshotResetEventData, AiScreenshotDeltaEventData, AiScreenshotQuestionEventData, AiScreenshotQuestionStartEventData, AiScreenshotQuestionDeltaEventData } from '@xiaochengzi/contracts/ai-scenes';

export type ScreenshotStreamField = AiScreenshotStreamField;
export type ScreenshotStreamEvent =
  | ({ type: 'reset' } & AiScreenshotResetEventData)
  | ({ type: 'delta' } & AiScreenshotDeltaEventData)
  | ({ type: 'question' } & AiScreenshotQuestionEventData)
  | { type: 'question.start'; data: AiScreenshotQuestionStartEventData; attempt: AiScreenshotStreamAttempt }
  | ({ type: 'question.delta' } & AiScreenshotQuestionDeltaEventData);

const fields = new Set<string>(['code', 'content', 'timeComplexity', 'spaceComplexity']);
const escapes: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

// This is a preview projection only. The complete JSON still passes through
// parseAlgorithmResult and the existing result/lease validation before success.
export class ScreenshotStreamProjection {
  private phase: 'prefix' | 'key' | 'colon' | 'value' | 'separator' | 'done' = 'prefix';
  private prefix = '';
  private key = '';
  private stringKind: 'key' | 'value' | null = null;
  private text = '';
  private escaped = false;
  private unicode: string | null = null;
  private skipDepth = 0;
  private skipString = false;
  private skipEscape = false;
  private skipping = false;
  private invalid = false;
  private codeDone = false;
  private deferred: Array<{ field: ScreenshotStreamField; content: string }> = [];
  private deltas = new Map<ScreenshotStreamField, string>();
  private emitted = new Map<ScreenshotStreamField, string>();
  private seen = new Set<string>();

  constructor(private readonly attempt: AiScreenshotStreamAttempt, private readonly emit: (event: ScreenshotStreamEvent) => void) {}

  push(chunk: string): void {
    this.deltas.clear();
    for (const char of chunk) {
      if (this.invalid || this.phase === 'done') break;
      if (this.phase === 'prefix') {
        this.prefix += char;
        const clean = this.prefix.trimStart();
        if (clean === '{' || /^```(?:json)?[\t ]*\r?\n\s*\{$/iu.test(clean)) { this.phase = 'key'; continue; }
        if (this.prefix.length > 128 || (clean && !clean.startsWith('`'))) this.invalid = true;
        continue;
      }
      if (this.skipping) {
        if (this.skipString) {
          if (this.skipEscape) this.skipEscape = false;
          else if (char === '\\') this.skipEscape = true;
          else if (char === '"') this.skipString = false;
        } else if (char === '"') this.skipString = true;
        else if (char === '[' || char === '{') this.skipDepth++;
        else if (char === ']' || (char === '}' && this.skipDepth > 0)) this.skipDepth--;
        else if (this.skipDepth === 0 && (char === ',' || char === '}')) {
          this.skipping = false; this.phase = char === ',' ? 'key' : 'done';
        }
        continue;
      }
      if (this.stringKind) {
        if (this.unicode !== null) {
          if (!/[\da-f]/iu.test(char)) { this.invalid = true; continue; }
          this.unicode += char;
          if (this.unicode.length === 4) { this.append(String.fromCharCode(parseInt(this.unicode, 16))); this.unicode = null; }
        } else if (this.escaped) {
          this.escaped = false;
          if (char === 'u') this.unicode = '';
          else if (Object.hasOwn(escapes, char)) this.append(escapes[char]!);
          else this.invalid = true;
        } else if (char === '\\') this.escaped = true;
        else if (char === '"') {
          if (this.stringKind === 'key') {
            this.key = this.text;
            if (this.seen.has(this.key)) { this.invalid = true; continue; }
            this.seen.add(this.key); this.phase = 'colon';
          } else {
            this.phase = 'separator';
            if (this.key === 'code') {
              this.flush(); this.codeDone = true;
              for (const item of this.deferred) this.emitDelta(item.field, item.content);
              this.deferred = [];
            }
          }
          this.stringKind = null; this.text = '';
        } else if (char.charCodeAt(0) < 32) this.invalid = true;
        else this.append(char);
        continue;
      }
      if (/\s/u.test(char)) continue;
      if (this.phase === 'key' && char === '"') { this.stringKind = 'key'; this.text = ''; }
      else if (this.phase === 'key' && char === '}') this.phase = 'done';
      else if (this.phase === 'colon' && char === ':') this.phase = 'value';
      else if (this.phase === 'value' && char === '"') { this.stringKind = 'value'; this.text = ''; }
      else if (this.phase === 'value') {
        this.skipping = true; this.skipDepth = char === '[' || char === '{' ? 1 : 0;
        this.skipString = false; this.skipEscape = false;
      } else if (this.phase === 'separator' && char === ',') this.phase = 'key';
      else if (this.phase === 'separator' && char === '}') this.phase = 'done';
      else this.invalid = true;
    }
    this.flush();
  }

  private append(value: string): void {
    if (this.stringKind === 'key') { this.text += value; if (this.text.length > 128) this.invalid = true; }
    else if (fields.has(this.key)) {
      const field = this.key as ScreenshotStreamField;
      this.deltas.set(field, (this.deltas.get(field) ?? '') + value);
    }
  }

  private flush(): void {
    for (const [field, content] of this.deltas) {
      if (field !== 'code' && !this.codeDone) this.deferred.push({ field, content });
      else this.emitDelta(field, content);
    }
    this.deltas.clear();
  }

  /** The final validation owner checks the actual emitted fields before settling success. */
  mismatchedField(result: Record<ScreenshotStreamField, string>): ScreenshotStreamField | undefined {
    for (const [field, content] of this.emitted) if (result[field] !== content) return field;
    return undefined;
  }

  private emitDelta(field: ScreenshotStreamField, content: string): void {
    this.emitted.set(field, (this.emitted.get(field) ?? '') + content);
    this.emit({ type: 'delta', attempt: this.attempt, field, content });
  }
}
