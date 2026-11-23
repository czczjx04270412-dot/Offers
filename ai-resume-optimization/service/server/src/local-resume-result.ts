import type { AiResumeDocument } from '@xiaochengzi/contracts/ai-scenes';
import { normalizeResumeOptimizationResult, SceneExecutionError } from './chat/scene-execution.service.js';
import { assembleResumeUnitEdits, resumeEditingUnits } from './local-resume-content.js';
import type { ResumeEditorialPlan } from './local-resume-plan.js';
import type { ResumeQualityAssessment } from './local-resume-quality.js';

export interface LocalResumeReviewSummary {
  reviewedUnits: number; changedUnits: number; retainedUnits: number; protectedUnits?: number;
  substantiveUnits: number; minorUnits: number; unmetUnits: number;
}
export interface LocalResumeUnitReview {
  unitId: string;
  action: ResumeEditorialPlan['action'];
  afterText: string | null;
  rationale: string;
}
export interface ParsedLocalResumeReview {
  analysisItems: unknown[];
  factGaps: unknown[];
  reviews: Map<string, LocalResumeUnitReview>;
  pending: Array<{ unitId: string; reason: string }>;
  rejectedRewrites: Array<{ unitId: string; reason: string }>;
  plans: ReadonlyMap<string, ResumeEditorialPlan>;
  planFeedback: Map<string, string>;
  quality: Map<string, ResumeQualityAssessment>;
}

// 原始简历和版本属于服务端请求快照，模型只负责生成需要判断与改写的字段。
export function localResumeGenerationInstruction(): string {
  return [
    'Return one strict JSON object with exactly one key: reviews. 不输出 optimizationPlan、analysisItems 或 factGaps。fixedPlans 是已确定的逐段目标，不能更改目标、action 或降低完成条件。',
    'Review EVERY entry in editingUnits exactly once with unitId, action, afterText, rationale. Match fixedPlans.action. Use null for keep, an empty string for remove, and a complete single-line replacement of unit.text for rewrite. Keep labels, structure, and other units under server control.',
    '逐段检查，不自行抽样。每条必须给出改写或保留结论，并在 rationale 中具体说明如何落实编辑计划。事实已充分时仍需检查重复、主次、句长和阅读效率；不要因关键词覆盖就跳过表达优化。也不为凑修改数量改写，不把缺失真实数据误当成无法优化已有内容。',
    '岗位要求和差距判断只依据本次 JD 原文。岗位知识是写作参考，不能将知识源中的通用语言、框架、学历或工具建议当作该 JD 的招聘要求。',
    'rewrite 保留所选句中的工作对象、个人动作、技术方法及相关验证或交付。requiredFacts 必须保真。remove 只针对已判定低相关或重复的正文，说明删减依据；直接岗位证据、个人职责限定及影响取舍的技术约束应保留。',
    '责任等级必须保持：参与不能升级为负责或主导，协助不能升级为独立。可用“作为团队成员”表达参与、用“接口”表达 API 等明确等义词，专有技术名称保留。引用其他段落的数字时必须来自同一经历块，保持数字对应对象、单位与含义。无法安全完成目标时说明原因，不得冒充目标已完成。',
    '先对照整份简历找已提供的事实，再判断缺口。已有测试用例数量、交付数量等信息时，不要再次询问其是否存在。无可靠效果数字时用原有测试、产物和交付表达结果，不编造提升率。',
    '按固定目标突出本人动作、具体实现和已有验证或交付，压缩空话。STAR 自然融入句子，不新增 STAR 标签、标题、括号说明或占位符。fixedPlans 中为 keep 的条目保留原句。',
    '缺失事实已由规划阶段单列。禁止在 afterText 写补充问题、“待补充”“请填写”等编辑提示。本阶段不输出 factGaps。若确实无法保真完成原定 rewrite 目标，可用 keep/null 并在 rationale 说明阻碍，服务端会明确记为目标未完成，不能冒充成功。',
    'If reviewFeedback is supplied, review only the supplied editingUnits again under the SAME fixedPlans. 修复具体问题，不能通过把 rewrite 改成 keep 来消除未完成的目标。不重复输出本次范围以外的段落。',
    'rationale 说明如何落实固定目标。只改连接词或同义词不能冒充结构、贡献或结果表达的改善。',
  ].join('\n');
}

export function parseLocalResumeReview(content: string, resumeDocument: AiResumeDocument, plans: ReadonlyMap<string, ResumeEditorialPlan>, requestedUnitIds?: string[]): ParsedLocalResumeReview {
  let generated: unknown;
  try { generated = JSON.parse(content) as unknown; }
  catch { throw new SceneExecutionError('PROVIDER_MALFORMED_RESPONSE', 'local resume model returned invalid JSON', 502); }
  const keys = ['reviews'];
  if (!generated || typeof generated !== 'object' || Array.isArray(generated)
    || Object.keys(generated).length !== keys.length || !keys.every(key => Object.hasOwn(generated, key))
    || !('reviews' in generated) || !Array.isArray(generated.reviews) || generated.reviews.length > 1000) {
    throw new SceneExecutionError('PROVIDER_MALFORMED_RESPONSE', 'local resume model returned an invalid result shape', 502);
  }
  const sourceUnits = resumeEditingUnits(resumeDocument);
  const planFeedback = new Map<string, string>();
  const rejectedPlans: Array<{ unitId: string; reason: string }> = [];
  const expected = new Set(requestedUnitIds ?? sourceUnits.map(unit => unit.unitId));
  const byId = new Map<string, unknown[]>();
  for (const value of generated.reviews) {
    if (value && typeof value === 'object' && 'unitId' in value && typeof value.unitId === 'string' && expected.has(value.unitId)) {
      const matches = byId.get(value.unitId) ?? [];
      matches.push(value); byId.set(value.unitId, matches);
    }
  }
  const reviews = new Map<string, LocalResumeUnitReview>();
  const pending: ParsedLocalResumeReview['pending'] = [];
  for (const unit of sourceUnits.filter(item => expected.has(item.unitId))) {
    const matches = byId.get(unit.unitId) ?? [];
    if (matches.length !== 1) { pending.push({ unitId: unit.unitId, reason: matches.length ? 'DUPLICATE_REVIEW' : 'MISSING_REVIEW' }); continue; }
    const value = matches[0] as Record<string, unknown>;
    if (Object.keys(value).length !== 4 || !['unitId', 'action', 'afterText', 'rationale'].every(key => Object.hasOwn(value, key))
      || !['rewrite', 'keep', 'remove'].includes(String(value.action)) || typeof value.rationale !== 'string'
      || !value.rationale.trim() || value.rationale.length > 4000
      || (value.action === 'keep' ? value.afterText !== null : value.action === 'remove' ? value.afterText !== '' : typeof value.afterText !== 'string')) {
      pending.push({ unitId: unit.unitId, reason: 'INVALID_REVIEW' }); continue;
    }
    const plan = plans.get(unit.unitId);
    if (!plan) {
      pending.push({ unitId: unit.unitId, reason: 'INVALID_EDITORIAL_PLAN' });
      continue;
    }
    if (value.action !== plan.action || (value.action === 'rewrite' && value.afterText === unit.text)) {
      pending.push({ unitId: unit.unitId, reason: 'PLAN_NOT_APPLIED' }); continue;
    }
    reviews.set(unit.unitId, value as unknown as LocalResumeUnitReview);
  }
  const edits = [...reviews.values()].filter(review => review.action !== 'keep')
    .map(review => ({ unitId: review.unitId, afterText: review.afterText, rationale: review.rationale }));
  const removals = new Set([...plans.values()].filter(plan => plan.action === 'remove').map(plan => plan.unitId));
  const checked = assembleResumeUnitEdits(resumeDocument, edits, new Map([...plans].map(([id, plan]) => [id, plan.factUnitIds])), removals);
  for (const rejection of checked.rejectedUnits) { reviews.delete(rejection.unitId); pending.push(rejection); }
  for (const item of pending.filter(item => item.reason === 'PLAN_NOT_APPLIED')) {
    rejectedPlans.push(item);
    planFeedback.set(item.unitId, '候选改写没有落实原定目标。');
  }
  return { analysisItems: [], factGaps: [], reviews, pending,
    rejectedRewrites: [...checked.rejectedUnits, ...rejectedPlans], plans, planFeedback, quality: new Map() };
}

export function mergeLocalResumeReviews(first: ParsedLocalResumeReview, repair: ParsedLocalResumeReview): ParsedLocalResumeReview {
  return { analysisItems: first.analysisItems, factGaps: first.factGaps,
    reviews: new Map([...first.reviews, ...repair.reviews]), pending: repair.pending, rejectedRewrites: repair.rejectedRewrites,
    plans: first.plans, planFeedback: repair.planFeedback, quality: new Map([...first.quality, ...repair.quality]) };
}

export function finalizeLocalResumeReview(
  base: Record<string, unknown>, review: ParsedLocalResumeReview, sourceSnapshotHash: string, resumeDocument: AiResumeDocument,
  options: { retainRejectedRewrites?: boolean } = {},
): { result: Record<string, unknown>; summary: LocalResumeReviewSummary } {
  const units = resumeEditingUnits(resumeDocument);
  const decisions = new Map(review.reviews);
  const protectedUnits = new Map<string, string>();
  let unmetUnits = 0;
  const warnings: Array<{ factGapId: string; category: 'OTHER'; description: string; relatedBlockId: string }> = [];
  const rejected = new Map(review.rejectedRewrites.map(item => [item.unitId, item.reason]));
  for (const pending of review.pending) {
    // Only decisions explicitly rejected or deferred by the pipeline may use the original.
    const unit = units.find(unit => unit.unitId === pending.unitId);
    if (!options.retainRejectedRewrites || !unit || rejected.get(pending.unitId) !== pending.reason) continue;
    decisions.set(unit.unitId, { unitId: unit.unitId, action: 'keep', afterText: null,
      rationale: '本段未通过编辑计划或源文保真校验，已保留原文。' });
    protectedUnits.set(unit.unitId, review.planFeedback.get(unit.unitId) ?? '候选改写未通过事实或结构校验。');
    if (['PLAN_NOT_APPLIED', 'QUALITY_GOAL_UNMET', 'QUALITY_CHECK_UNAVAILABLE', 'PLAN_UNAVAILABLE', 'REVIEW_CHECK_UNAVAILABLE'].includes(pending.reason)) unmetUnits += 1;
  }
  if (units.some(unit => !decisions.has(unit.unitId))) {
    throw new SceneExecutionError('RESUME_REVIEW_INCOMPLETE', 'local resume review did not cover all source units', 502);
  }
  const rewrites = [...decisions.values()].filter(item => item.action !== 'keep');
  if (rewrites.some(item => !review.quality.has(item.unitId) || review.quality.get(item.unitId)!.verdict === 'UNMET')) {
    throw new SceneExecutionError('RESUME_QUALITY_INVALID', 'resume changes lack independent quality acceptance', 502);
  }
  const edits = rewrites.map(item => {
    const assessment = review.quality.get(item.unitId)!;
    return { unitId: item.unitId, afterText: item.afterText,
      rationale: `${assessment.verdict === 'SUBSTANTIVE' ? '实质优化' : '措辞调整'} · 目标：${review.plans.get(item.unitId)!.goal}\n验收：${assessment.reason}`.slice(0, 4000) };
  });
  const removals = new Set(rewrites.filter(item => item.action === 'remove').map(item => item.unitId));
  const assembled = assembleResumeUnitEdits(resumeDocument, edits, new Map([...review.plans].map(([id, plan]) => [id, plan.factUnitIds])), removals);
  const changedBlocks = assembled.suggestions.filter(item => item.beforeText !== item.afterText);
  const suggestions = changedBlocks.filter(item => item.beforeText.length <= 30_000 && item.afterText.length <= 30_000).slice(0, 200);
  const deliveredBlocks = new Set(suggestions.map(item => item.targetBlockId));
  const unavailableBlocks = new Set(changedBlocks.map(item => item.targetBlockId).filter(id => !deliveredBlocks.has(id)));
  const assembledIds = new Set(assembled.appliedUnitIds);
  const appliedUnits = units.filter(unit => assembledIds.has(unit.unitId) && deliveredBlocks.has(unit.targetBlockId));
  for (const unit of units) if (assembledIds.has(unit.unitId) && unavailableBlocks.has(unit.targetBlockId)) {
    protectedUnits.set(unit.unitId, '该区块合并后的改写超出结果长度或数量上限。');
    unmetUnits += 1;
  }
  const existingGapIds = new Set(review.factGaps.flatMap(value => value && typeof value === 'object' && 'factGapId' in value ? [value.factGapId] : []));
  for (const unit of units.filter(unit => protectedUnits.has(unit.unitId)).slice(0, 10)) {
    let index = warnings.length + 1;
    while (existingGapIds.has(`protected-review-${index}`)) index += 1;
    const factGapId = `protected-review-${index}`;
    existingGapIds.add(factGapId);
    const location = [unit.sectionTitle, unit.blockTitle, unit.label].filter(Boolean).join(' · ');
    const goal = review.plans.get(unit.unitId)?.goal;
    warnings.push({ factGapId, category: 'OTHER', relatedBlockId: unit.targetBlockId,
      description: `「${location}」${goal ? '未完成本次优化目标' : '待核对'}，已保留原文。${goal ? `优化目标：${goal.replace(/[。！？.!?]+$/u, '')}。` : ''}${protectedUnits.get(unit.unitId)!}`.slice(0, 4000) });
  }
  const result = normalizeResumeOptimizationResult(base, JSON.stringify({
    analysisItems: review.analysisItems, suggestions, factGaps: [...warnings, ...review.factGaps].slice(0, 100),
    kind: 'RESUME_OPTIMIZATION', sourceSnapshotHash, resumeDocument,
  }), sourceSnapshotHash);
  return { result, summary: { reviewedUnits: units.length, changedUnits: appliedUnits.length,
    retainedUnits: units.length - appliedUnits.length,
    substantiveUnits: appliedUnits.filter(item => review.quality.get(item.unitId)!.verdict === 'SUBSTANTIVE').length,
    minorUnits: appliedUnits.filter(item => review.quality.get(item.unitId)!.verdict === 'MINOR').length, unmetUnits,
    ...(protectedUnits.size ? { protectedUnits: protectedUnits.size } : {}) } };
}
