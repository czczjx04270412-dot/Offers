import { AI_RESUME_ANALYSIS_STATUSES, AI_RESUME_FACT_GAP_CATEGORIES, type AiResumeDocument } from '@xiaochengzi/contracts/ai-scenes';
import { resumeEditingUnits } from './local-resume-content.js';
import { resumeOptimizationEmptyExample, SceneExecutionError } from './chat/scene-execution.service.js';

export interface ResumeEditorialPlan {
  unitId: string;
  action: 'rewrite' | 'keep' | 'remove';
  goal: string;
  factUnitIds: string[];
}

export const resumeEditorialInstruction = [
  '本阶段只诊断和确定编辑目标，不生成改写正文。Return one strict JSON object with exactly three keys: optimizationPlan, analysisItems, factGaps.',
  'optimizationPlan 是数组，每个 editingUnits 条目一项，严格只有 unitId, action, goal 三个字段。action 为 rewrite、keep 或 remove；goal 必须结合本次 JD 和 selectedRuleIds 对应规则，说明本段是否提供岗位需要的证据，以及保留、改写或删减的理由。',
  '先按目标岗位的交付要求选材，再决定保留简历中的哪些事实。对明显不支持 JD、也不解释关键产品取舍或交付结果的独立正文条目，以及重复条目，可逐条设为 remove。可以删除多条低相关内容。保留直接和可迁移的证据、解释贡献所需的上下文和限定语。',
  '例如 JD 要写 PRD，现有项目只有技术实现时，优先找同项目已知的需求、业务规则或验收证据。需要核实的 PRD 内容进入 factGaps，不能把技术方案直接写成 PRD。仅当技术细节能解释 JD 关心的决策、协作或交付时才保留。',
  '先区分必须、优先、可迁移证据和未体现的事实，再确定每段的编辑目标。不能通过改写学历、毕业时间、技术使用或经历，制造满足要求的假象。',
  '逐一检查求职定位、实习、项目、技能、岗位匹配能力、个人优势的阅读价值，而不只检查关键词是否齐全。对于已按 JD 写过的简历，更要检查长句、重复、技术堆叠、本人动作与结果的层次。已覆盖关键词不能单独作为 keep 理由。',
  '每个经历块整体组织 STAR：背景交代一次，突出与岗位职责有关的本人动作、交付和验证。不同条目各承担一个重点。技能、能力概括和优势避免复述完整项目链路，保持个人责任及事实边界。',
  '按与 JD 的相关性压缩技术堆叠、重复引导语和泛化套话。保留所选动作的个人责任、已有结果和上下文。缺少效果数字时用已完成产物或验证方式。',
  '修改必须产生可解释的收益：更短、更易读、更突出本人动作、清楚关联问题与实现或更聚焦 JD。不要只把“持续优化”换成“定位问题、持续优化”。keep 必须说明具体证据及为什么已经简洁、没有重复、无法在事实范围内进一步改善。修改数量由真实编辑问题决定，不设置最低数量。',
  'goal 必须写明原句的具体问题、编辑动作和可检查的完成条件。例如消除哪处重复、让哪个个人动作与已有验证对应。不要只写优化表达、提升匹配度、符合 STAR。目标确定后，改写和补查阶段都不能重新规划或改成 keep。',
  '求职定位、能力概括、技能、自我评价和个人优势同样遵守事实范围：可对照全篇判断重复，但不能添加别的经历块中的新数字。若本句无需变化，计划和结论都明确写 keep，不要用 rewrite 返回完全相同的原句。',
].join('\n');

export function localResumePlanningInstruction(): string {
  const { analysisItems, factGaps } = resumeOptimizationEmptyExample('');
  return [resumeEditorialInstruction,
    `analysisItems 必须包含示例中的八个维度，每项严格为 dimension, status, summary, evidence。状态为 ${AI_RESUME_ANALYSIS_STATUSES.join(', ')}；NOT_EVALUATED 的 evidence 为空，其余引用输入事实。`,
    `factGaps 每项为 factGapId, category, description, relatedBlockId, jobFocus。category 为 ${AI_RESUME_FACT_GAP_CATEGORIES.join(', ')}。jobFocus 含 jdQuote（JD 逐字原句）、ruleIds（仅用 jobWiki 中该原句对应的规则，无适用规则时为空）、question（让用户回忆的第一个简短问题）。`,
    '只列影响 JD 关键工作且在现有事实中确实缺少的证据。每项优先绑定具体项目或经历的块 ID，请用户回忆那段经历中的一个动作或交付物。有了产物再核实本人具体写了什么、改了哪里。仅在无法定位经历时 relatedBlockId 为 null。禁止把格式问题、通用 STAR 信息或与 JD 无关的数字当作待补充事项。',
    'analysisItems 和 factGaps 遵循下列空示例的字段和枚举。optimizationPlan 必须覆盖每个 editingUnits 一次，不设最低改写数。',
    JSON.stringify({ optimizationPlan: [], analysisItems, factGaps }),
  ].join('\n');
}

export function inspectLocalResumePlan(content: string, document: AiResumeDocument) {
  let value: Record<string, unknown>;
  try { value = JSON.parse(content) as Record<string, unknown>; }
  catch { return undefined; }
  if (!value || Array.isArray(value) || Object.keys(value).length !== 3
    || !['optimizationPlan', 'analysisItems', 'factGaps'].every(key => Object.hasOwn(value, key))
    || !Array.isArray(value.optimizationPlan)
    || !Array.isArray(value.analysisItems) || !Array.isArray(value.factGaps) || value.factGaps.length > 100) {
    return undefined;
  }
  const plans = parseResumeEditorialPlans(value.optimizationPlan, document);
  return { plans, analysisItems: value.analysisItems, factGaps: value.factGaps, suppliedUnits: value.optimizationPlan.length };
}

export function parseLocalResumePlan(content: string, document: AiResumeDocument) {
  const result = inspectLocalResumePlan(content, document);
  if (!result) throw new SceneExecutionError('PROVIDER_MALFORMED_RESPONSE', 'invalid resume planning shape', 502);
  if (result.plans.size !== resumeEditingUnits(document).length || result.suppliedUnits !== result.plans.size) {
    throw new SceneExecutionError('RESUME_REVIEW_INCOMPLETE', 'editorial plan did not cover all source units', 502);
  }
  return result;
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
      || !['rewrite', 'keep', 'remove'].includes(item.action) || typeof item.goal !== 'string' || !item.goal.trim() || item.goal.length > 2000
      || typeof item.unitId !== 'string' || occurrences.get(item.unitId) !== 1) continue;
    const unit = units.get(item.unitId);
    if (!unit) continue;
    plans.set(unit.unitId, Object.freeze({ unitId: item.unitId, action: item.action, goal: item.goal,
      factUnitIds: [...units.values()].filter(fact => fact.targetBlockId === unit.targetBlockId).map(fact => fact.unitId) }));
  }
  return plans;
}
