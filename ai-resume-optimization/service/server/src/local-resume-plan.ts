import { AI_RESUME_ANALYSIS_STATUSES, AI_RESUME_FACT_GAP_CATEGORIES, type AiResumeDocument } from '@xiaochengzi/contracts/ai-scenes';
import { resumeEditingUnits } from './local-resume-content.js';
import { resumeOptimizationEmptyExample, SceneExecutionError } from './chat/scene-execution.service.js';

export interface ResumeEditorialPlan {
  unitId: string;
  action: 'rewrite' | 'keep';
  goal: string;
  factUnitIds: string[];
}

export const resumeEditorialInstruction = [
  '本阶段只诊断和确定编辑目标，不生成改写正文。Return one strict JSON object with exactly three keys: optimizationPlan, analysisItems, factGaps.',
  'optimizationPlan 是数组，每个 editingUnits 条目一项，严格只有 unitId, action, goal 三个字段。action 为 rewrite 或 keep；goal 必须结合本次 JD 和 selectedRuleIds 对应规则，指出该段的具体问题、应如何改善及与其他段的分工。不要输出 ruleIds、jdQuotes、factUnitIds 或其他字段；事实范围由服务端管理。',
  '先区分必须、优先、可迁移证据和未体现的事实，再确定每段的编辑目标。不能通过改写学历、毕业时间、技术使用或经历，制造满足要求的假象。',
  '逐一检查求职定位、实习、项目、技能、岗位匹配能力、个人优势的阅读价值，而不只检查关键词是否齐全。对于已按 JD 写过的简历，更要检查长句、重复、技术堆叠、本人动作与结果的层次。已覆盖关键词不能单独作为 keep 理由。',
  '每个经历块整体组织 STAR：背景交代一次；突出本人动作、关键实现和已有验证；不同条目各承担一个重点。技能、能力概括和优势避免再次复述完整项目链路，可基于原事实改写为更紧凑的能力表达。保留用户的独立经历和事实边界。',
  '对于超过 100 个字符的密集段落，优先删除重复引导语和泛化套话、调整主次，尽量压缩约 15%–30%，但不能为了压缩丢掉关键技术、个人职责或已有结果。缺少效果数字时使用已完成产物和验证方式，已有事实仍可优化。',
  '修改必须产生可解释的收益：更短、更易读、更突出本人动作、清楚关联问题与实现或更聚焦 JD。不要只把“持续优化”换成“定位问题、持续优化”。keep 必须说明具体证据及为什么已经简洁、没有重复、无法在事实范围内进一步改善。修改数量由真实编辑问题决定，不设置最低数量。',
  'goal 必须写明原句的具体问题、编辑动作和可检查的完成条件。例如消除哪处重复、让哪个个人动作与已有验证对应。不要只写优化表达、提升匹配度、符合 STAR。目标确定后，改写和补查阶段都不能重新规划或改成 keep。',
  '求职定位、能力概括、技能、自我评价和个人优势同样遵守事实范围：可对照全篇判断重复，但不能添加别的经历块中的新数字。若本句无需变化，计划和结论都明确写 keep，不要用 rewrite 返回完全相同的原句。',
].join('\n');

export function localResumePlanningInstruction(): string {
  const { analysisItems, factGaps } = resumeOptimizationEmptyExample('');
  return [resumeEditorialInstruction,
    `analysisItems 必须包含示例中的八个维度，每项严格为 dimension, status, summary, evidence。状态为 ${AI_RESUME_ANALYSIS_STATUSES.join(', ')}；NOT_EVALUATED 的 evidence 为空，其余引用输入事实。`,
    `factGaps 每项严格为 factGapId, category, description, relatedBlockId。category 为 ${AI_RESUME_FACT_GAP_CATEGORIES.join(', ')}。只询问原文和 additionalFacts 中都没有的必要事实，relatedBlockId 使用块 ID 或 null。`,
    'analysisItems 和 factGaps 遵循下列空示例的字段和枚举。optimizationPlan 必须覆盖每个 editingUnits 一次，不设最低改写数。',
    JSON.stringify({ optimizationPlan: [], analysisItems, factGaps }),
  ].join('\n');
}

export function parseLocalResumePlan(content: string, document: AiResumeDocument) {
  let value: Record<string, unknown>;
  try { value = JSON.parse(content) as Record<string, unknown>; }
  catch { throw new SceneExecutionError('PROVIDER_MALFORMED_RESPONSE', 'invalid resume planning JSON', 502); }
  if (!value || Array.isArray(value) || Object.keys(value).length !== 3
    || !['optimizationPlan', 'analysisItems', 'factGaps'].every(key => Object.hasOwn(value, key))
    || !Array.isArray(value.optimizationPlan)
    || !Array.isArray(value.analysisItems) || !Array.isArray(value.factGaps) || value.factGaps.length > 100) {
    throw new SceneExecutionError('PROVIDER_MALFORMED_RESPONSE', 'invalid resume planning shape or incomplete coverage', 502);
  }
  const plans = parseResumeEditorialPlans(value.optimizationPlan, document);
  if (plans.size !== resumeEditingUnits(document).length || value.optimizationPlan.length !== plans.size) {
    throw new SceneExecutionError('RESUME_REVIEW_INCOMPLETE', 'editorial plan did not cover all source units', 502);
  }
  return { plans, analysisItems: value.analysisItems, factGaps: value.factGaps };
}

export function parseResumeEditorialPlans(value: unknown, document: AiResumeDocument): Map<string, ResumeEditorialPlan> {
  const plans = new Map<string, ResumeEditorialPlan>();
  if (!Array.isArray(value) || value.length > 1000) return plans;
  const units = new Map(resumeEditingUnits(document).map(unit => [unit.unitId, unit]));
  const occurrences = new Map<string, number>();
  for (const item of value) if (item && typeof item === 'object' && typeof item.unitId === 'string') occurrences.set(item.unitId, (occurrences.get(item.unitId) ?? 0) + 1);
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length !== 3
      || !['unitId', 'action', 'goal'].every(key => Object.hasOwn(item, key))
      || !['rewrite', 'keep'].includes(item.action) || typeof item.goal !== 'string' || !item.goal.trim() || item.goal.length > 2000
      || typeof item.unitId !== 'string' || occurrences.get(item.unitId) !== 1) continue;
    const unit = units.get(item.unitId);
    if (!unit) continue;
    plans.set(unit.unitId, Object.freeze({ unitId: item.unitId, action: item.action, goal: item.goal,
      factUnitIds: [...units.values()].filter(fact => fact.targetBlockId === unit.targetBlockId).map(fact => fact.unitId) }));
  }
  return plans;
}
