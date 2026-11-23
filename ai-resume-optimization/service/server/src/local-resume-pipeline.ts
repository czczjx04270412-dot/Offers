import { resumeBodySize, resumeLayoutIssue, type ResumeLayout } from '@knowvia/ai-resume-optimization/layout';
import type { AiResumeDocument } from '@xiaochengzi/contracts/ai-scenes';
import { resumeEditingUnits } from './local-resume-content.js';
import { inspectLocalResumePlan, localResumePlanningInstruction } from './local-resume-plan.js';
import { localResumeGenerationInstruction, mergeLocalResumeReviews, parseLocalResumeReview, type ParsedLocalResumeReview } from './local-resume-result.js';
import { inspectResumeQuality, resumeQualityInstruction } from './local-resume-quality.js';
import { SceneExecutionError } from './chat/scene-execution.service.js';
import { ProviderError } from './providers/provider-router.js';

export type ResumeGenerationPhase = 'plan' | 'rewrite' | 'quality';
export type ResumeGenerate = (phase: ResumeGenerationPhase, instruction: string, payload: Record<string, unknown>) => Promise<string>;

export function isRecoverableResumeProviderError(error: unknown): error is ProviderError {
  return error instanceof ProviderError
    && ['PROVIDER_UNAVAILABLE', 'PROVIDER_EMPTY_RESPONSE', 'PROVIDER_MALFORMED_STREAM', 'PROVIDER_OUTPUT_LIMIT'].includes(error.code);
}

export async function runLocalResumeReview(document: AiResumeDocument, generate: ResumeGenerate, requestId?: string, layout?: ResumeLayout): Promise<ParsedLocalResumeReview> {
  const sourceUnits = resumeEditingUnits(document);
  const extraPerUnit = layout && Math.floor(layout.extraChars / Math.max(1, sourceUnits.length));
  const units = sourceUnits.map(unit => ({ ...unit,
    ...(extraPerUnit !== undefined && { maxBodyChars: resumeBodySize(unit.text) + extraPerUnit }) }));
  const log = (event: string, details: Record<string, unknown>) => console.warn(JSON.stringify({ event, requestId, ...details }));
  const repairOutput = async (phase: ResumeGenerationPhase, instruction: string, payload: Record<string, unknown>, hasUsableWork: boolean) => {
    try { return await generate(phase, instruction, payload); }
    catch (error) {
      if (!hasUsableWork || !isRecoverableResumeProviderError(error)) throw error;
      log('resume-local-repair-unavailable', { phase, code: error.code });
      return '{}';
    }
  };
  const planningInstruction = localResumePlanningInstruction();
  const firstPlan = inspectLocalResumePlan(await generate('plan', planningInstruction, { editingUnits: units }), document);
  const missing = units.filter(unit => !firstPlan?.plans.has(unit.unitId));
  let repairPlan: ReturnType<typeof inspectLocalResumePlan>;
  if (!firstPlan || missing.length) {
    const reason = firstPlan ? 'PLAN_MISSING_OR_INVALID_UNIT' : 'PLAN_INVALID_RESPONSE';
    log('resume-local-plan-repair', { unitCount: missing.length, reason });
    repairPlan = inspectLocalResumePlan(await repairOutput('plan',
      `${planningInstruction}\n补查仅处理本批 editingUnits。每段只填一次，保留完整的外层字段。`,
      { editingUnits: missing, reviewFeedback: { reason } }, !!firstPlan?.plans.size), document);
    if (!firstPlan && !repairPlan) throw new SceneExecutionError('PROVIDER_MALFORMED_RESPONSE', 'invalid resume planning shape after repair', 502);
  }
  const planning = {
    plans: new Map(firstPlan?.plans),
    analysisItems: firstPlan?.analysisItems ?? repairPlan?.analysisItems ?? [],
    factGaps: firstPlan?.factGaps ?? repairPlan?.factGaps ?? [],
  };
  for (const unit of missing) {
    const repaired = repairPlan?.plans.get(unit.unitId);
    if (repaired) planning.plans.set(unit.unitId, repaired);
  }
  if (units.length && !planning.plans.size) {
    throw new SceneExecutionError('RESUME_REVIEW_INCOMPLETE', 'no valid editorial plans after repair', 502);
  }
  const plannedUnits = units.filter(unit => planning.plans.has(unit.unitId));
  const write = async (selected: typeof units, feedback: Array<{ unitId: string; reason: string; detail?: string }> = [], hasUsableWork = false) => {
    const ids = selected.map(unit => unit.unitId);
    if (!ids.length) return parseLocalResumeReview('{"reviews":[]}', document, planning.plans, ids);
    const content = await repairOutput('rewrite', localResumeGenerationInstruction(), {
      editingUnits: selected,
      fixedPlans: selected.map(unit => {
        const { unitId, action, goal } = planning.plans.get(unit.unitId)!;
        return { unitId, action, goal };
      }), reviewFeedback: feedback,
    }, hasUsableWork);
    try {
      return parseLocalResumeReview(content, document, planning.plans, ids);
    } catch (error) {
      if (!(error instanceof SceneExecutionError) || error.code !== 'PROVIDER_MALFORMED_RESPONSE') throw error;
      const empty = parseLocalResumeReview('{"reviews":[]}', document, planning.plans, ids);
      for (const item of empty.pending) item.reason = 'INVALID_REVIEW';
      return empty;
    }
  };
  const audit = async (review: ParsedLocalResumeReview, priorAudit = false) => {
    for (const unit of units) {
      const decision = review.reviews.get(unit.unitId);
      if (!layout || !decision || decision.action === 'keep') continue;
      const issue = resumeLayoutIssue(unit.text, decision.afterText || '', unit.maxBodyChars);
      if (!issue) continue;
      review.reviews.delete(unit.unitId);
      const rejection = { unitId: unit.unitId, reason: 'LAYOUT_CONSTRAINT' };
      review.pending.push(rejection);
      review.rejectedRewrites.push(rejection);
      review.planFeedback.set(unit.unitId, issue);
    }
    const candidates = units.flatMap(unit => {
      const decision = review.reviews.get(unit.unitId);
      return decision && decision.action !== 'keep' ? [{ unitId: unit.unitId, goal: planning.plans.get(unit.unitId)!.goal,
        before: unit.text, after: decision.afterText!, ...(decision.action === 'remove' ? { removal: true } : {}) }] : [];
    });
    if (!candidates.length) return;
    const first = inspectResumeQuality(await repairOutput('quality', resumeQualityInstruction, { candidates }, priorAudit), candidates);
    review.quality = first.accepted;
    if (first.issues.size) {
      const outstanding = candidates.filter(candidate => first.issues.has(candidate.unitId));
      log('resume-local-quality-repair', { unitCount: outstanding.length, reasons: [...new Set(first.issues.values())] });
      const correction = '只核对本批 candidates，不改写正文。逐字引用本批 before 和 after。修复 reviewFeedback 中的错误。';
      const repair = inspectResumeQuality(await repairOutput('quality', `${resumeQualityInstruction}\n${correction}`, {
        candidates: outstanding, reviewFeedback: [...first.issues].map(([unitId, reason]) => ({ unitId, reason })),
      }, priorAudit || first.accepted.size > 0), outstanding);
      for (const [id, assessment] of repair.accepted) review.quality.set(id, assessment);
      if (repair.issues.size) {
        log('resume-local-quality-unresolved', { unitCount: repair.issues.size, reasons: [...new Set(repair.issues.values())] });
        if (!review.quality.size && !priorAudit) throw new SceneExecutionError('RESUME_QUALITY_INVALID', 'no candidate passed quality response validation', 502);
        for (const unitId of repair.issues.keys()) {
          review.reviews.delete(unitId);
          const rejection = { unitId, reason: 'QUALITY_CHECK_UNAVAILABLE' };
          review.pending.push(rejection);
          review.rejectedRewrites.push(rejection);
          review.planFeedback.set(unitId, '这段改写缺少可核对的验收结论。');
        }
      }
    }
    for (const assessment of review.quality.values()) {
      if (assessment.verdict !== 'UNMET') continue;
      review.reviews.delete(assessment.unitId);
      const rejection = { unitId: assessment.unitId, reason: 'QUALITY_GOAL_UNMET' };
      review.pending.push(rejection);
      review.rejectedRewrites.push(rejection);
      review.planFeedback.set(assessment.unitId, assessment.reason);
    }
  };
  // 计划独立生成并固定，补查只修改候选句，不能覆盖或降低原定目标。
  let review = await write(plannedUnits);
  review.analysisItems = planning.analysisItems;
  review.factGaps = planning.factGaps;
  await audit(review);
  const repairable = review.pending.filter(item => item.reason !== 'QUALITY_CHECK_UNAVAILABLE');
  if (repairable.length) {
    const pending = new Set(repairable.map(item => item.unitId));
    log('resume-local-review-repair', { unitCount: pending.size, reasons: [...new Set(repairable.map(item => item.reason))] });
    const repair = await write(units.filter(unit => pending.has(unit.unitId)), repairable.map(item => ({ ...item,
      ...(review.planFeedback.has(item.unitId) ? { detail: review.planFeedback.get(item.unitId)! } : {}) })), review.reviews.size > 0);
    await audit(repair, review.quality.size > 0);
    repair.pending.push(...review.pending.filter(item => !pending.has(item.unitId)));
    repair.rejectedRewrites.push(...review.rejectedRewrites.filter(item => !pending.has(item.unitId)));
    for (const [id, detail] of review.planFeedback) if (!pending.has(id)) repair.planFeedback.set(id, detail);
    review = mergeLocalResumeReviews(review, repair);
  }
  const preserveOriginal = (unitId: string, reason: string, detail: string) => {
    const rejection = { unitId, reason };
    review.rejectedRewrites.push(rejection);
    review.planFeedback.set(unitId, detail);
    return rejection;
  };
  // A remaining missing decision is a deferred original, never an accepted edit.
  if (review.reviews.size || review.rejectedRewrites.length) {
    const rejected = new Set(review.rejectedRewrites.map(item => item.unitId));
    review.pending = review.pending.map(item => rejected.has(item.unitId) ? item
      : preserveOriginal(item.unitId, 'REVIEW_CHECK_UNAVAILABLE', '逐段改写补查后仍缺少有效结论。'));
  }
  for (const unit of units) if (!planning.plans.has(unit.unitId)) {
    review.pending.push(preserveOriginal(unit.unitId, 'PLAN_UNAVAILABLE', '这段在自动补查后仍缺少有效的优化计划。'));
  }
  if (review.pending.length) log('resume-local-review-unresolved', { unitCount: review.pending.length,
    reasons: [...new Set(review.pending.map(item => item.reason))] });
  return review;
}
