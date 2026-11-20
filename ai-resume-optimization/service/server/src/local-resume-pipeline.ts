import type { AiResumeDocument } from '@xiaochengzi/contracts/ai-scenes';
import { resumeEditingUnits } from './local-resume-content.js';
import { localResumePlanningInstruction, parseLocalResumePlan } from './local-resume-plan.js';
import { localResumeGenerationInstruction, mergeLocalResumeReviews, parseLocalResumeReview, type ParsedLocalResumeReview } from './local-resume-result.js';
import { parseResumeQuality, resumeQualityInstruction } from './local-resume-quality.js';

export type ResumeGenerationPhase = 'plan' | 'rewrite' | 'quality';
export type ResumeGenerate = (phase: ResumeGenerationPhase, instruction: string, payload: Record<string, unknown>) => Promise<string>;

export async function runLocalResumeReview(document: AiResumeDocument, generate: ResumeGenerate): Promise<ParsedLocalResumeReview> {
  const units = resumeEditingUnits(document);
  const planning = parseLocalResumePlan(await generate('plan', localResumePlanningInstruction(), { editingUnits: units }), document);
  const write = async (selected: typeof units, feedback: Array<{ unitId: string; reason: string; detail?: string }> = []) => {
    const content = await generate('rewrite', localResumeGenerationInstruction(), {
      editingUnits: selected,
      fixedPlans: selected.map(unit => {
        const { unitId, action, goal } = planning.plans.get(unit.unitId)!;
        return { unitId, action, goal };
      }), reviewFeedback: feedback,
    });
    return parseLocalResumeReview(content, document, planning.plans, selected.map(unit => unit.unitId));
  };
  const audit = async (review: ParsedLocalResumeReview) => {
    const candidates = units.flatMap(unit => {
      const decision = review.reviews.get(unit.unitId);
      return decision && decision.action !== 'keep' ? [{ unitId: unit.unitId, goal: planning.plans.get(unit.unitId)!.goal,
        before: unit.text, after: decision.afterText!, ...(decision.action === 'remove' ? { removal: true } : {}) }] : [];
    });
    if (!candidates.length) return;
    review.quality = parseResumeQuality(await generate('quality', resumeQualityInstruction, { candidates }), candidates);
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
  let review = await write(units);
  review.analysisItems = planning.analysisItems;
  review.factGaps = planning.factGaps;
  await audit(review);
  if (review.pending.length) {
    const pending = new Set(review.pending.map(item => item.unitId));
    console.warn(JSON.stringify({ event: 'resume-local-review-repair', unitCount: pending.size,
      reasons: [...new Set(review.pending.map(item => item.reason))] }));
    const repair = await write(units.filter(unit => pending.has(unit.unitId)), review.pending.map(item => ({ ...item,
      ...(review.planFeedback.has(item.unitId) ? { detail: review.planFeedback.get(item.unitId)! } : {}) })));
    await audit(repair);
    review = mergeLocalResumeReviews(review, repair);
  }
  if (review.pending.length) console.warn(JSON.stringify({ event: 'resume-local-review-unresolved', unitCount: review.pending.length,
    reasons: [...new Set(review.pending.map(item => item.reason))] }));
  return review;
}
