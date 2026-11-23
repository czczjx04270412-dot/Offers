
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assertAiSceneExecutionResponse, type AiResumeDocument } from '@xiaochengzi/contracts/ai-scenes';
import { resumeOptimizationEmptyExample } from '../src/chat/scene-execution.service.js';
import { resumeEditingUnits } from '../src/local-resume-content.js';
import { finalizeLocalResumeReview, mergeLocalResumeReviews, parseLocalResumeReview } from '../src/local-resume-result.js';
import { parseLocalResumePlan } from '../src/local-resume-plan.js';
import { parseResumeQuality } from '../src/local-resume-quality.js';
import { runLocalResumeReview } from '../src/local-resume-pipeline.js';
import { LocalResumeResultCache } from '../src/local-resume-cache.js';

function source(): AiResumeDocument {
  return { schemaVersion: 'resume-document-v1', identity: { fullName: '合成候选人', headline: null, contacts: [] }, sections: [{
    sectionId: 'section-1', sectionType: 'PROJECT', title: '项目经历', blocks: [{ blockId: 'project-1', blockType: 'PROJECT',
      title: '报名项目', subtitle: null, dateRange: null, location: null,
      body: '- 梳理报名需求。\n- 完成原型设计。\n- 整理测试记录。', bullets: [] }],
  }] };
}
function plan(document = source(), action = 'rewrite') {
  return { optimizationPlan: resumeEditingUnits(document).map(unit => ({ unitId: unit.unitId, action,
    goal: '突出报名需求与设计、验证产物的联系，保留个人动作与事实。' })),
    analysisItems: resumeOptimizationEmptyExample('').analysisItems, factGaps: [] };
}
function base() {
  const requestId = randomUUID();
  return { requestId, clientRequestId: requestId, configId: randomUUID(), configReleaseVersion: 1,
    scene: 'RESUME_OPTIMIZATION', mode: 'TEXT', status: 'COMPLETED', modelPolicyVersion: 1, skillReleaseVersion: 1,
    modelId: 'deepseek-flash', backupUsed: false, generatedAt: new Date().toISOString() };
}
function parse(reviews: unknown[], document = source(), planning = plan(document), requested?: string[]) {
  const fixed = parseLocalResumePlan(JSON.stringify(planning), document);
  return { ...parseLocalResumeReview(JSON.stringify({ reviews }), document, fixed.plans, requested),
    analysisItems: fixed.analysisItems, factGaps: fixed.factGaps };
}
function quality(candidate: { unitId: string; goal: string; before: string; after: string }, verdict = 'SUBSTANTIVE') {
  return parseResumeQuality(JSON.stringify({ assessments: [{ unitId: candidate.unitId, verdict, reason: '原有问题、动作与交付联系更清楚。',
    beforeEvidence: candidate.before, afterEvidence: candidate.after }] }), [candidate]);
}

describe('fixed editorial goals and independent quality acceptance', () => {
  it('does not allow a writer to replace a fixed plan', () => {
    const document = source(), fixed = parseLocalResumePlan(JSON.stringify(plan(document)), document);
    expect(() => parseLocalResumeReview(JSON.stringify({ ...plan(document), reviews: [] }), document, fixed.plans)).toThrow('invalid result shape');
  });

  it.each(['missing', 'duplicate', 'invalid-goal', 'extra-field', 'unknown-unit'])('rejects a %s goal before rewriting', kind => {
    const document = source(), planning = plan(document);
    if (kind === 'missing') planning.optimizationPlan.pop();
    if (kind === 'duplicate') planning.optimizationPlan.push(planning.optimizationPlan[0]!);
    if (kind === 'invalid-goal') planning.optimizationPlan[0]!.goal = '';
    if (kind === 'extra-field') Object.assign(planning.optimizationPlan[0]!, { afterText: '不属于计划阶段' });
    if (kind === 'unknown-unit') planning.optimizationPlan[0]!.unitId = 'another-unit';
    expect(() => parseLocalResumePlan(JSON.stringify(planning), document)).toThrow('did not cover all');
  });

  it.each(['noop', 'downgrade'])('keeps a %s rewrite visibly unmet after repair', kind => {
    const document = source(), units = resumeEditingUnits(document);
    const reviews = units.map(unit => ({ unitId: unit.unitId, action: kind === 'noop' ? 'rewrite' : 'keep',
      afterText: kind === 'noop' ? unit.text : null, rationale: '试图绕过原定编辑目标。' }));
    const first = parse(reviews, document), repair = parse(reviews, document);
    const merged = mergeLocalResumeReviews(first, repair);
    expect(merged.plans).toBe(first.plans);
    expect([...merged.plans.values()].every(goal => goal.action === 'rewrite')).toBe(true);
    const finished = finalizeLocalResumeReview(base(), merged, 'sha256:' + 'a'.repeat(64), document, { retainRejectedRewrites: true });
    expect(finished.summary).toMatchObject({ changedUnits: 0, substantiveUnits: 0, minorUnits: 0, unmetUnits: 3, protectedUnits: 3 });
    expect(finished.result.factGaps).toHaveLength(3);
  });

  it.each(['missing', 'duplicate', 'invalid'])('does not disguise %s review as retention', kind => {
    const document = source(), units = resumeEditingUnits(document);
    const records: unknown[] = units.map(unit => ({ unitId: unit.unitId, action: 'keep', afterText: null, rationale: '已有具体事实。' }));
    if (kind === 'missing') records.pop();
    if (kind === 'duplicate') records.push(records[0]);
    if (kind === 'invalid') Object.assign(records[0]!, { afterText: '不符合 keep' });
    expect(() => finalizeLocalResumeReview(base(), parse(records, document, plan(document, 'keep')),
      'sha256:' + 'a'.repeat(64), document, { retainRejectedRewrites: true })).toThrow('did not cover all');
  });

  it('allows justified all-keep planning without a rewrite quota', () => {
    const document = source();
    const records = resumeEditingUnits(document).map(unit => ({ unitId: unit.unitId, action: 'keep', afterText: null, rationale: '原句已有明确动作和产物。' }));
    const finished = finalizeLocalResumeReview(base(), parse(records, document, plan(document, 'keep')), 'sha256:' + 'b'.repeat(64), document);
    expect(finished.summary).toMatchObject({ reviewedUnits: 3, changedUnits: 0, substantiveUnits: 0, minorUnits: 0 });
  });

  it('requires independent acceptance before applying safe-looking text', () => {
    const document = source(), records = resumeEditingUnits(document).map(unit => ({ unitId: unit.unitId,
      action: 'rewrite', afterText: '围绕报名流程' + unit.text, rationale: '自称已改善表达。' }));
    expect(() => finalizeLocalResumeReview(base(), parse(records, document), 'sha256:' + 'a'.repeat(64), document)).toThrow('lack independent');
  });

  it('protects an oversized assembled block and computes counts from deliverable edits', () => {
    const document = source();
    const original = document.sections[0]!.blocks[0]!;
    original.body = '梳理报名需求。\n完成原型设计。';
    document.sections[0]!.blocks.push({ ...original, blockId: 'project-2', body: '整理测试记录。' });
    const units = resumeEditingUnits(document);
    const records = units.map(unit => ({ unitId: unit.unitId, action: 'rewrite',
      afterText: unit.targetBlockId === original.blockId ? '改写文本'.repeat(4000) : '整理试用记录并归纳测试发现。', rationale: '合成候选改写。' }));
    const parsed = parse(records, document);
    for (const [index, unit] of units.entries()) parsed.quality.set(unit.unitId, {
      unitId: unit.unitId, verdict: 'SUBSTANTIVE', reason: '合成检查', beforeEvidence: unit.text, afterEvidence: records[index]!.afterText.slice(0, 10),
    });
    const finished = finalizeLocalResumeReview(base(), parsed, 'sha256:' + 'a'.repeat(64), document, { retainRejectedRewrites: true });
    expect(finished.summary).toMatchObject({ reviewedUnits: 3, changedUnits: 1, substantiveUnits: 1, minorUnits: 0, unmetUnits: 2, protectedUnits: 2 });
    expect(finished.result.suggestions).toEqual([expect.objectContaining({ targetBlockId: 'project-2' })]);
    expect(finished.result.factGaps).toHaveLength(2);
  });

  it('does not count a one-character replacement as substantive even when the model praises it', () => {
    const candidate = { unitId: 'unit-1', goal: '修正语法', before: '参与处理资料分散、人工整理效率低等问题。', after: '参与处理资料分散、人工整理效率低的问题。' };
    expect(quality(candidate).get('unit-1')?.verdict).toBe('MINOR');
    expect(quality(candidate, 'UNMET').get('unit-1')?.verdict).toBe('UNMET');
  });

  it('rejects fabricated quality evidence and missing decisions', () => {
    const candidate = { unitId: 'unit-1', goal: '明确验证', before: '完成原型设计。', after: '围绕报名流程完成原型设计。' };
    expect(() => parseResumeQuality(JSON.stringify({ assessments: [] }), [candidate])).toThrow('ungrounded');
    expect(() => parseResumeQuality(JSON.stringify({ assessments: [{ unitId: 'unit-1', verdict: 'SUBSTANTIVE', reason: '合成判断',
      beforeEvidence: '原文没有的事实', afterEvidence: candidate.after }] }), [candidate])).toThrow('ungrounded');
  });

  it('retries unmet quality under the same goal and only applies the accepted replacement', async () => {
    const document = source(), unit = resumeEditingUnits(document)[0]!;
    document.sections[0]!.blocks[0]!.body = unit.text;
    const fixed = plan(document); let writes = 0; const goals: unknown[] = [];
    const parsed = await runLocalResumeReview(document, async (phase, _instruction, payload) => {
      if (phase === 'plan') return JSON.stringify(fixed);
      if (phase === 'rewrite') {
        goals.push(payload.fixedPlans);
        return JSON.stringify({ reviews: [{ unitId: unit.unitId, action: 'rewrite',
          afterText: ++writes === 1 ? '整理报名需求。' : '围绕报名流程梳理需求，明确原型设计的输入。', rationale: '执行固定目标。' }] });
      }
      const candidate = (payload.candidates as Array<{ before: string; after: string }>)[0]!;
      return JSON.stringify({ assessments: [{ unitId: unit.unitId, verdict: writes === 1 ? 'UNMET' : 'SUBSTANTIVE',
        reason: writes === 1 ? '只替换动词，尚未说明与原型输入的联系。' : '明确了原有需求梳理与原型输入的关系。',
        beforeEvidence: candidate.before, afterEvidence: candidate.after }] });
    });
    expect(goals).toHaveLength(2);
    expect(goals[0]).toEqual(goals[1]);
    const responseBase = base();
    const finished = finalizeLocalResumeReview(responseBase, parsed, 'sha256:' + 'a'.repeat(64), document);
    expect(finished.summary).toMatchObject({ changedUnits: 1, substantiveUnits: 1, minorUnits: 0, unmetUnits: 0 });
    assertAiSceneExecutionResponse({ ...responseBase, result: finished.result });
  });

  it('still blocks inflated responsibilities and fabricated metrics before quality review', () => {
    const document = source();
    document.sections[0]!.blocks[0]!.body = '- 参与完成开发并测试 30 条用例。';
    const unit = resumeEditingUnits(document)[0]!;
    const parsed = parse([{ unitId: unit.unitId, action: 'rewrite', afterText: '主导完成开发并测试 30 条用例，效率提升 50%。', rationale: '合成越界改写。' }], document);
    expect(parsed.reviews.size).toBe(0);
    expect(parsed.rejectedRewrites).toHaveLength(1);
    const finished = finalizeLocalResumeReview(base(), parsed, 'sha256:' + 'a'.repeat(64), document, { retainRejectedRewrites: true });
    expect(finished.summary).toMatchObject({ changedUnits: 0, protectedUnits: 1 });
    expect(finished.result.suggestions).toEqual([]);
  });
});

describe('bounded process-memory resume result reuse', () => {
  it('returns independent copies and expires without extending retention on reads', () => {
    let now = 100;
    const cache = new LocalResumeResultCache<{ value: string }>(2, 1000, () => now);
    const result = { value: '完成结果' };
    cache.set('source-a', result);
    result.value = '调用方后续修改';
    const reused = cache.get('source-a')!;
    expect(reused.value).toBe('完成结果');
    reused.value = '读取方后续修改';
    now = 1099;
    expect(cache.get('source-a')!.value).toBe('完成结果');
    now = 1100;
    expect(cache.get('source-a')).toBeUndefined();
  });

  it('evicts the least recently used completed result at capacity', () => {
    const cache = new LocalResumeResultCache<number>(2);
    cache.set('a', 1); cache.set('b', 2);
    expect(cache.get('a')).toBe(1);
    cache.set('c', 3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
  });
});
