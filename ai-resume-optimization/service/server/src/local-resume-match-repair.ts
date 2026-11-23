import type { AiResumeDocument } from '@xiaochengzi/contracts/ai-scenes';
import { SceneExecutionError } from './chat/scene-execution.service.js';
import { invalid, readMatchRows, resolveMatchRow, type MatchSources, type ResumeRequirementMatch } from './local-resume-match.js';

const MAX_REPAIRS = 2;
type PendingRow = { position: number; requirement: unknown; reason: string };
type Repair = { reason: string; pending?: PendingRow[] };

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validationReason(error: unknown): string {
  if (error instanceof SceneExecutionError && error.code === 'RESUME_MATCH_INVALID') return error.message;
  throw error;
}

// Only an unambiguous replacement for a requested position can enter the result.
function replacements(rows: unknown[], pending: PendingRow[]) {
  const requested = new Set(pending.map(row => row.position));
  const byPosition = new Map<number, unknown>();
  for (const row of rows) {
    if (!object(row) || typeof row.position !== 'number' || !requested.has(row.position)) continue;
    byPosition.set(row.position, byPosition.has(row.position) ? undefined : row.requirement);
  }
  return byPosition;
}

export async function* generateResumeMatch(options: {
  jd: string; before: AiResumeDocument; after: AiResumeDocument; sources: MatchSources; signal: AbortSignal;
  generate: (repair?: Repair) => Promise<string>;
}): AsyncGenerator<{ type: 'repair'; attempt: number } | { type: 'result'; requirements: ResumeRequirementMatch[] }> {
  const { jd, before, after, sources, signal } = options;
  const accepted = new Map<number, ResumeRequirementMatch>();
  const labels = new Set<string>();
  let repair: Repair | undefined;
  for (let attempt = 0; attempt <= MAX_REPAIRS; attempt++) {
    signal.throwIfAborted();
    if (attempt) yield { type: 'repair', attempt };
    signal.throwIfAborted();
    const content = await options.generate(repair);
    signal.throwIfAborted();
    let rows: unknown[];
    try { rows = readMatchRows(content); }
    catch (error) { repair = { ...repair, reason: validationReason(error) }; continue; }

    const previous = repair?.pending;
    const changes = previous && replacements(rows, previous);
    const targets = previous ?? rows.map((requirement, index) => ({ position: index + 1, requirement }));
    const pending: PendingRow[] = [];
    for (const { position, requirement } of targets) {
      const candidate = changes ? changes.get(position) : requirement;
      try {
        if (candidate === undefined) invalid('须为该位置恰好返回一个修正项。');
        const row = resolveMatchRow(candidate, position, sources, jd, before, after);
        if (changes && object(requirement)) {
          const anchor = sources.jdSources.find(source => source.sourceId === requirement.jdSourceId);
          if (anchor && (!object(candidate) || candidate.jdSourceId !== anchor.sourceId)) invalid('保留本项原先的岗位来源。');
          if (typeof requirement.label === 'string' && requirement.label.trim() && requirement.label.length <= 120
            && !labels.has(requirement.label) && row.label !== requirement.label) invalid('保留本项原先的标签。');
        }
        if (labels.has(row.label)) invalid('标签与另一条已核对要求重复，请区分对应的岗位要求。');
        accepted.set(position, row);
        labels.add(row.label);
      } catch (error) {
        pending.push({ position, requirement, reason: validationReason(error) });
      }
    }
    if (!pending.length) {
      yield { type: 'result', requirements: [...accepted].sort(([a], [b]) => a - b).map(([, row]) => row) };
      return;
    }
    repair = { reason: '仅修正 pending 中列出的岗位要求。', pending };
  }
  invalid('岗位依据经两次修正仍未通过校验。');
}
