import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { request as httpRequest } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildLocalResumeApp, loadLocalResumeConfig, type LocalResumeConfig } from '../src/local-resume-server.js';
import { resumeOptimizationEmptyExample } from '../src/chat/scene-execution.service.js';
import { resumeEditingUnits } from '../src/local-resume-content.js';

const config: LocalResumeConfig = { port: 5190, frontendOrigin: 'http://127.0.0.1:5186', apiKey: 'synthetic-deepseek-key',
  baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', knowledgeDirectory: 'unused', skillPath: 'unused' };
const headers = { host: '127.0.0.1:5190', origin: config.frontendOrigin };
const knowledge = { select: () => ({ status: 'matched' as const, revision: 'test', roles: [], instruction: 'Use STAR and the selected product rules.' }) };

function payload() {
  const resumeDocument = { schemaVersion: 'resume-document-v1', identity: { fullName: '合成候选人', headline: null, contacts: [] }, sections: [{
    sectionId: 'section-0', sectionType: 'PROJECT', title: '项目经历', blocks: [{ blockId: 'section-0-block-0', blockType: 'PROJECT',
      title: '报名项目', subtitle: null, dateRange: null, location: null, body: '完成报名流程原型并记录测试反馈。', bullets: [] }],
  }] };
  return { requestId: randomUUID(), jobDescription: '产品实习生，参与用户反馈整理和原型验证。', resumeDocument,
    additionalFacts: { education: [{ courses: '数据库、产品设计', gpa: '3.6' }] },
    sourceSnapshotHash: `sha256:${createHash('sha256').update(JSON.stringify(resumeDocument)).digest('hex')}` };
}


function sse(result: unknown, finishReason = 'stop') {
  return new Response([
    `data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(result) }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finishReason }] })}\n\n`,
    'data: [DONE]\n\n',
  ].join(''), { headers: { 'content-type': 'text/event-stream' } });
}
function phaseInput(init: RequestInit | undefined) {
  return JSON.parse(JSON.parse(init!.body as string).messages[1].content);
}
function modelResponse(input: ReturnType<typeof payload>, init: RequestInit | undefined,
  options: { reviews?: Array<{ unitId: string; action: string; afterText: string | null; rationale: string }>; keep?: string[] } = {}) {
  const request = phaseInput(init);
  const units = resumeEditingUnits(input.resumeDocument as Parameters<typeof resumeEditingUnits>[0]);
  if (request.phase === 'plan') return sse({
    optimizationPlan: units.map(unit => ({ unitId: unit.unitId, action: options.keep?.includes(unit.unitId) ? 'keep' : 'rewrite',
      goal: '将原有流程动作与验证产物联系起来，避免只列动作。' })),
    analysisItems: resumeOptimizationEmptyExample(input.sourceSnapshotHash).analysisItems,
    factGaps: [{ factGapId: 'gap-1', category: 'MISSING_METRIC', description: '请补充实际测试人数及任务完成情况。', relatedBlockId: 'section-0-block-0' }],
  });
  if (request.phase === 'rewrite') return sse({ reviews: options.reviews ?? request.editingUnits.map((unit: { unitId: string }) => ({
    unitId: unit.unitId, action: options.keep?.includes(unit.unitId) ? 'keep' : 'rewrite',
    afterText: options.keep?.includes(unit.unitId) ? null : '围绕报名流程完成原型设计，并整理测试反馈。', rationale: '落实流程动作与验证产物的目标。',
  })) });
  if (request.phase === 'quality') return sse({ assessments: request.candidates.map((candidate: { unitId: string; before: string; after: string }) => ({
    unitId: candidate.unitId, verdict: 'SUBSTANTIVE', reason: '流程动作与验证产物的关联更清楚。', beforeEvidence: candidate.before, afterEvidence: candidate.after,
  })) });
  throw new Error('Unexpected phase');
}

describe('local DeepSeek resume API', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('plans, rewrites and verifies with STAR while preserving the public contract', async () => {
    const input = payload(), phases: string[] = [];
    const upstream = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe('https://api.deepseek.com/chat/completions');
      expect((init?.headers as Record<string, string>).authorization).toBe(`Bearer ${config.apiKey}`);
      const body = JSON.parse(init!.body as string), request = phaseInput(init);
      phases.push(request.phase);
      expect(body).toMatchObject({ model: 'deepseek-flash', stream: true, temperature: 0, thinking: { type: 'disabled' }, response_format: { type: 'json_object' } });
      expect(body.messages[0].content).toContain('Use STAR');
      expect(request.resumeDocument).toEqual(input.resumeDocument);
      expect(request.additionalFacts).toEqual(input.additionalFacts);
      if (request.phase === 'rewrite') expect(request.fixedPlans[0].goal).toContain('验证产物');
      return modelResponse(input, init);
    });
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    try {
      const response = await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input });
      expect(response.statusCode).toBe(200);
      expect(phases).toEqual(['plan', 'rewrite', 'quality']);
      expect(response.json()).toMatchObject({ status: 'COMPLETED', modelId: 'deepseek-flash', clientRequestId: input.requestId,
        result: { kind: 'RESUME_OPTIMIZATION', sourceSnapshotHash: input.sourceSnapshotHash, resumeDocument: input.resumeDocument,
          suggestions: [expect.objectContaining({ factGap: false, rationale: expect.stringContaining('实质优化') })] } });
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body).not.toContain(config.apiKey);
      expect(response.headers['x-resume-reviewed-units']).toBe('1');
      expect(response.headers['x-resume-changed-units']).toBe('1');
      expect(response.headers['x-resume-substantive-units']).toBe('1');
      expect(response.headers['x-resume-minor-units']).toBe('0');
      expect(response.headers['x-resume-unmet-units']).toBe('0');
    } finally { await app.close(); }
  });

  it('audits bulk removal of unrelated project details and hands off the exact PRD requirement', async () => {
    const input = payload();
    const jdQuote = '负责撰写 PRD 并说明业务规则';
    input.jobDescription = '产品实习生\n' + jdQuote;
    const body = ['- 用 TypeScript 实现接口。', '- 配置 HTTP 请求重试。', '- 整理报名流程和用户反馈。'].join('\n');
    input.resumeDocument.sections[0]!.blocks[0]!.body = body;
    input.sourceSnapshotHash = 'sha256:' + createHash('sha256').update(JSON.stringify(input.resumeDocument)).digest('hex');
    const unitIds = resumeEditingUnits(input.resumeDocument as Parameters<typeof resumeEditingUnits>[0]).map(unit => unit.unitId);
    const focus = { jdQuote, ruleIds: ['PM-05', 'PM-06'], question: '你亲手写过或改过哪份需求文档？' };
    const gap = { factGapId: 'prd', category: 'MISSING_RESPONSIBILITY', description: '核实报名项目中本人的 PRD 贡献。', relatedBlockId: 'section-0-block-0',
      jobFocus: { ...focus, ruleIds: ['DEV-03'] } };
    const ruleCards = [{ id: 'PM-05', title: '产物用途', content: '明确产物如何进入交付。' }];
    const selected = { ...knowledge.select(), roles: [{ id: 'product', documentId: 'ROLE-PM', sourceFile: '产品岗位简历优化规则.md',
      version: '1.1', hash: '', directions: [], ruleIds: ['PM-05', 'PM-06'] }], ruleCards, jobScopes: [{ quote: jdQuote, ruleIds: focus.ruleIds }] };
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge: { select: () => selected }, fetchImpl: async (_url, init) => {
      const request = phaseInput(init);
      if (request.phase === 'plan') return sse({
        optimizationPlan: unitIds.map((unitId, i) => ({ unitId, action: i < 2 ? 'remove' : 'keep', goal: i < 2 ? '删减与本次产品交付无关的接口实现细节。' : '保留岗位相关的用户反馈和流程证据。' })),
        analysisItems: resumeOptimizationEmptyExample(input.sourceSnapshotHash).analysisItems,
        factGaps: [gap, { ...gap, factGapId: 'fake', jobFocus: { ...focus, jdQuote: '必须有三年经验' } }],
      });
      if (request.phase === 'rewrite') return sse({ reviews: request.fixedPlans.map((plan: { unitId: string; action: string }) => ({
        unitId: plan.unitId, action: plan.action, afterText: plan.action === 'remove' ? '' : null, rationale: '按岗位保留和删减正文。',
      })) });
      expect(request.candidates).toHaveLength(2);
      return sse({ assessments: request.candidates.map((candidate: { unitId: string; before: string; removal?: boolean }) => {
        expect(candidate.removal).toBe(true);
        return { unitId: candidate.unitId, verdict: 'SUBSTANTIVE', reason: '低相关的独立技术细节。', beforeEvidence: candidate.before, afterEvidence: '' };
      }) });
    } });
    try {
      const response = await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input });
      expect(response.statusCode).toBe(200);
      expect(response.headers['x-resume-job-focused']).toBe('1');
      expect(response.json().result.suggestions[0]).toMatchObject({ beforeText: body, afterText: '- 整理报名流程和用户反馈。' });
      expect(response.json().result.factGaps[0].jobFocus).toEqual(focus);
      expect(response.json().result.factGaps).toHaveLength(1);
      expect((await app.inject({ method: 'POST', url: '/api/resume/role-guidance', headers, payload: { jobDescription: input.jobDescription } })).json()).toEqual({ ruleCards });
      const scoped = { jobDescription: input.jobDescription, quotes: [jdQuote] };
      expect((await app.inject({ method: 'POST', url: '/api/resume/role-guidance', headers, payload: scoped })).json())
        .toEqual({ ruleCards, jobScopes: selected.jobScopes, revision: selected.revision });
      expect((await app.inject({ method: 'POST', url: '/api/resume/role-guidance', headers, payload: { ...scoped, quotes: ['JD 以外的内容'] } })).statusCode).toBe(400);
    } finally { await app.close(); }
  });

  it('reloads configuration without exposing the key', async () => {
    const input = payload(); let current = { ...config, apiKey: '' };
    const upstream = vi.fn<typeof fetch>(async (_url, init) => modelResponse(input, init));
    const app = await buildLocalResumeApp({ loadConfig: async () => current, knowledge, fetchImpl: upstream });
    try {
      expect((await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input })).statusCode).toBe(503);
      expect(upstream).not.toHaveBeenCalled();
      current = config;
      expect((await app.inject({ url: '/api/resume/health', headers })).json()).toEqual({ status: 'ready', provider: 'deepseek', model: 'deepseek-flash' });
      expect((await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input })).statusCode).toBe(200);
    } finally { await app.close(); }
  });

  it('preserves all six project bullets and reports an unsafe or downgraded rewrite as unmet', async () => {
    const input = payload();
    const lines = ['- **项目定位**：构建知识问答 Agent。', '- **知识处理**：完成文档解析和 Metadata 标记。',
      '- **Agent 能力**：设计 4 类 Skill。', '- **RAG 优化**：通过 Query Rewrite、Top-K 和 JSON 输出处理检索结果。',
      '- **工程实现**：使用 TypeScript 开发 HTTP API。', '- **项目交付**：独立完成 Demo 与 README。'];
    input.resumeDocument.sections[0]!.blocks[0]!.body = lines.join('\n');
    input.sourceSnapshotHash = `sha256:${createHash('sha256').update(JSON.stringify(input.resumeDocument)).digest('hex')}`;
    const units = resumeEditingUnits(input.resumeDocument as Parameters<typeof resumeEditingUnits>[0]);
    const keep = units.filter((_, index) => index !== 0 && index !== 3).map(unit => unit.unitId);
    const upstream = vi.fn<typeof fetch>(async (_url, init) => {
      const request = phaseInput(init);
      const reviews = request.editingUnits?.map((unit: { unitId: string }) => ({
        unitId: unit.unitId, action: request.reviewFeedback?.length || keep.includes(unit.unitId) ? 'keep' : 'rewrite',
        afterText: request.reviewFeedback?.length || keep.includes(unit.unitId) ? null : unit.unitId === units[0]!.unitId
          ? '构建知识问答 Agent（补充：业务效果）。' : '采用 Query Rewrite、Top-K 处理检索结果，并以 JSON 统一输出字段。',
        rationale: '落实原定目标。',
      }));
      return modelResponse(input, init, { reviews, keep });
    });
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    try {
      const response = await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input });
      expect(response.statusCode).toBe(200);
      const output = response.json().result;
      expect(output.suggestions).toHaveLength(1);
      expect(output.suggestions[0].afterText.split('\n')).toHaveLength(6);
      for (const line of lines.filter(line => !line.includes('RAG'))) expect(output.suggestions[0].afterText).toContain(line);
      expect(output.suggestions[0].afterText).not.toContain('补充');
      expect(response.headers['x-resume-changed-units']).toBe('1');
      expect(response.headers['x-resume-protected-units']).toBe('1');
      expect(response.headers['x-resume-unmet-units']).toBe('1');
      expect(output.factGaps[0].description).toContain('未完成本次优化目标');
    } finally { await app.close(); }
  });

  it.each([{ host: 'evil.example', origin: config.frontendOrigin }, { host: '127.0.0.1:5190', origin: 'https://evil.example' }, { host: '127.0.0.1:5190' }])('requires local host and frontend origin', async requestHeaders => {
    const upstream = vi.fn<typeof fetch>(), app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    try {
      expect((await app.inject({ method: 'POST', url: '/api/resume/optimize', headers: requestHeaders, payload: payload() })).statusCode).toBe(403);
      expect(upstream).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it.each(['mismatched-hash', 'invalid-document'])('rejects %s before generation', async kind => {
    const input = payload();
    if (kind === 'mismatched-hash') input.sourceSnapshotHash = 'sha256:' + 'a'.repeat(64);
    else input.resumeDocument.sections[0]!.blocks[0]!.blockType = 'INVALID';
    const upstream = vi.fn<typeof fetch>(), app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    try {
      expect((await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input })).statusCode).toBe(kind === 'mismatched-hash' ? 409 : 422);
      expect(upstream).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it.each(['changed-source', 'wrong-hash', 'truncated', 'rate-limited'])('rejects %s without applying partial output', async kind => {
    const upstream = vi.fn<typeof fetch>(async () => kind === 'rate-limited' ? new Response('', { status: 429 }) :
      sse({ optimizationPlan: [], analysisItems: [], factGaps: [], ...(kind === 'changed-source' ? { resumeDocument: {} } : kind === 'wrong-hash' ? { sourceSnapshotHash: 'wrong' } : {}) }, kind === 'truncated' ? 'length' : 'stop'));
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    try {
      const response = await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: payload() });
      expect(response.statusCode).toBe(kind === 'rate-limited' ? 429 : 502);
      expect(response.json()).not.toHaveProperty('result');
      expect(upstream).toHaveBeenCalledTimes(kind === 'rate-limited' ? 1 : 2);
    } finally { await app.close(); }
  });

  it('binds consecutive requests to the current source draft', async () => {
    let input = payload();
    const upstream = vi.fn<typeof fetch>(async (_url, init) => {
      const request = phaseInput(init);
      expect(request.resumeDocument).toEqual(input.resumeDocument);
      const reviews = request.editingUnits?.map((unit: { unitId: string }) => ({ unitId: unit.unitId, action: 'rewrite',
        afterText: input.resumeDocument.sections[0]!.blocks[0]!.body.startsWith('完成') ? '梳理报名流程并完成原型，整理测试反馈。' : '围绕报名需求设计原型，并记录流程验证反馈。',
        rationale: '执行固定目标。' }));
      return modelResponse(input, init, { reviews });
    });
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    try {
      for (let index = 0; index < 2; index += 1) {
        const response = await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input });
        expect(response.statusCode).toBe(200);
        const result = response.json().result;
        expect(result.resumeDocument).toEqual(input.resumeDocument);
        expect(result.suggestions[0].beforeText).toBe(input.resumeDocument.sections[0]!.blocks[0]!.body);
        input = { ...input, requestId: randomUUID(), resumeDocument: structuredClone(input.resumeDocument) };
        input.resumeDocument.sections[0]!.blocks[0]!.body = result.suggestions[0].afterText;
        input.sourceSnapshotHash = `sha256:${createHash('sha256').update(JSON.stringify(input.resumeDocument)).digest('hex')}`;
      }
      expect(upstream).toHaveBeenCalledTimes(6);
    } finally { await app.close(); }
  });

  it.each(['network', 'server-unavailable'])('recovers once from %s before receiving content', async kind => {
    const input = payload(); let attempts = 0;
    const upstream = vi.fn<typeof fetch>(async (_url, init) => {
      if (++attempts === 1) { if (kind === 'network') throw new TypeError('synthetic reset'); return new Response('', { status: 503 }); }
      return modelResponse(input, init);
    });
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    try {
      expect((await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input })).statusCode).toBe(200);
      expect(upstream).toHaveBeenCalledTimes(4);
    } finally { await app.close(); }
  });

  it.each(['network', 'invalid-json', 'invalid-schema', 'truncated', 'rate-limited'])('releases the request after %s fails', async kind => {
    const input = payload(); let failing = true;
    const upstream = vi.fn<typeof fetch>(async (_url, init) => {
      if (!failing) return modelResponse(input, init);
      if (kind === 'network') throw new TypeError('synthetic reset');
      if (kind === 'rate-limited') return new Response('', { status: 429 });
      if (kind === 'invalid-json') return new Response('data: {"choices":[{"delta":{"content":"{"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      return sse({ unsupported: true }, kind === 'truncated' ? 'length' : 'stop');
    });
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    try {
      expect((await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input })).statusCode).toBe(kind === 'rate-limited' ? 429 : 502);
      expect(upstream).toHaveBeenCalledTimes(kind === 'rate-limited' ? 1 : 2);
      failing = false;
      expect((await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input })).statusCode).toBe(200);
      const logs = JSON.stringify(vi.mocked(console.warn).mock.calls);
      for (const secret of [config.apiKey, input.resumeDocument.identity.fullName, input.jobDescription]) expect(logs).not.toContain(secret);
    } finally { await app.close(); }
  });

  it('cancels during recovery without another provider call', async () => {
    const upstream = vi.fn<typeof fetch>(async () => { throw new TypeError('synthetic reset'); });
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream, timeoutMs: 25 });
    try {
      const response = await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: payload() });
      expect(response.json().error.code).toBe('PROVIDER_CANCELLED');
      expect(upstream).toHaveBeenCalledTimes(1);
    } finally { await app.close(); }
  });

  it('repairs missing reviews under unchanged goals and refuses a second incomplete review', async () => {
    const input = payload(); let incomplete = true; const fixed: unknown[] = [];
    const upstream = vi.fn<typeof fetch>(async (_url, init) => {
      const request = phaseInput(init);
      if (request.phase === 'rewrite') { fixed.push(request.fixedPlans); if (incomplete) return sse({ reviews: [] }); }
      return modelResponse(input, init);
    });
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    try {
      const failed = await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input });
      expect(failed.json().error.code).toBe('RESUME_REVIEW_INCOMPLETE');
      expect(fixed[0]).toEqual(fixed[1]);
      incomplete = false;
      expect((await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input })).statusCode).toBe(200);
      expect(upstream).toHaveBeenCalledTimes(6);
    } finally { await app.close(); }
  });

  it('does not apply or cache results with missing quality acceptance', async () => {
    const input = payload(); let invalid = true;
    const upstream = vi.fn<typeof fetch>(async (_url, init) => invalid && phaseInput(init).phase === 'quality' ? sse({ assessments: [] }) : modelResponse(input, init));
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    try {
      const failed = await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input });
      expect(failed.json().error.code).toBe('RESUME_QUALITY_INVALID');
      invalid = false;
      const response = await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input });
      expect(response.statusCode).toBe(200);
      expect(response.headers['x-resume-result-reused']).toBe('false');
    } finally { await app.close(); }
  });

  it.each(['recovered', 'invalid-evidence', 'provider-down'])('rechecks only unverifiable quality and protects unresolved changes (%s)', async outcome => {
    const input = payload();
    const recover = outcome === 'recovered';
    input.resumeDocument.sections[0]!.blocks[0]!.body = '- 整理报名流程并完成原型。\n- 记录试用反馈并更新方案。';
    input.sourceSnapshotHash = 'sha256:' + createHash('sha256').update(JSON.stringify(input.resumeDocument)).digest('hex');
    const audited: string[][] = [];
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: async (_url, init) => {
      const request = phaseInput(init);
      if (request.phase === 'rewrite') return sse({ reviews: request.editingUnits.map((unit: { unitId: string; text: string }) => ({
        unitId: unit.unitId, action: 'rewrite', afterText: unit.text.includes('报名') ? '梳理报名流程并交付原型。' : '根据试用反馈调整方案。',
        rationale: '交代实际交付和反馈用途。',
      })) });
      if (request.phase !== 'quality') return modelResponse(input, init);
      audited.push(request.candidates.map((item: { unitId: string }) => item.unitId));
      if (outcome === 'provider-down' && (audited.length === 2 || audited.length === 3)) return new Response('', { status: 503 });
      return sse({ assessments: request.candidates.map((item: { unitId: string; before: string; after: string }, index: number) => ({
        unitId: item.unitId, verdict: 'SUBSTANTIVE', reason: '落实编辑目标。',
        beforeEvidence: item.before, afterEvidence: audited.length === 1 && index === 1 || audited.length === 2 && !recover ? '不存在的引文' : item.after,
      })) });
    } });
    try {
      const response = await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input });
      expect(response.statusCode).toBe(200);
      expect(audited).toHaveLength(outcome === 'provider-down' ? 3 : 2);
      expect(audited[1]).toEqual([audited[0]![1]]);
      expect(response.headers['x-resume-changed-units']).toBe(recover ? '2' : '1');
      expect(response.json().result.suggestions[0].afterText).toContain(recover ? '根据试用反馈调整方案。' : '记录试用反馈并更新方案。');
      if (!recover) {
        expect(response.headers['x-resume-unmet-units']).toBe('1');
        const next = await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: { ...input, requestId: randomUUID() } });
        expect(next.headers['x-resume-result-reused']).toBe('false');
        expect(next.headers['x-resume-changed-units']).toBe('2');
      }
    } finally { await app.close(); }
  });

  it.each(['broken-stream', 'truncated', 'empty'])('restarts only the interrupted quality stream (%s)', async kind => {
    const input = payload(), phases: string[] = [];
    let failed = false;
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: async (_url, init) => {
      const { phase } = phaseInput(init);
      phases.push(phase);
      if (phase !== 'quality' || failed) return modelResponse(input, init);
      failed = true;
      if (kind === 'truncated') return sse({ assessments: [] }, 'length');
      if (kind === 'empty') return new Response('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      const encoder = new TextEncoder();
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"{"}}]}\n\n')); },
        pull(controller) { controller.error(new TypeError('connection reset')); },
      }));
    } });
    try {
      const response = await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input });
      expect(response.statusCode).toBe(200);
      expect(response.headers['x-resume-changed-units']).toBe('1');
      expect(phases).toEqual(['plan', 'rewrite', 'quality', 'quality']);
    } finally { await app.close(); }
  });

  it.each(['plan', 'rewrite'])('repairs an incomplete %s without replacing already validated work', async phase => {
    const input = payload();
    input.resumeDocument.sections[0]!.blocks[0]!.body = '- 整理报名流程并完成原型。\n- 记录试用反馈并更新方案。';
    input.sourceSnapshotHash = 'sha256:' + createHash('sha256').update(JSON.stringify(input.resumeDocument)).digest('hex');
    const attempts: string[][] = [];
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: async (_url, init) => {
      const context = phaseInput(init);
      if (context.phase === phase) attempts.push(context.editingUnits.map((unit: { unitId: string }) => unit.unitId));
      const selected = context.phase === phase && attempts.length === 1 ? context.editingUnits.slice(0, 1) : context.editingUnits;
      if (context.phase === 'plan') return sse({ optimizationPlan: selected.map((unit: { unitId: string }) => ({
        unitId: unit.unitId, action: 'rewrite', goal: '明确实际交付和试用反馈。',
      })), analysisItems: resumeOptimizationEmptyExample(input.sourceSnapshotHash).analysisItems, factGaps: [] });
      if (context.phase === 'rewrite') return sse({ reviews: selected.map((unit: { unitId: string; text: string }) => ({
        unitId: unit.unitId, action: 'rewrite', afterText: unit.text.includes('报名') ? '梳理报名流程并交付原型。' : '根据试用反馈调整方案。',
        rationale: '交代实际交付和反馈用途。',
      })) });
      return modelResponse(input, init);
    } });
    try {
      const response = await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input });
      expect(response.statusCode).toBe(200);
      expect(attempts).toHaveLength(2);
      expect(attempts[1]).toEqual([attempts[0]![1]]);
      expect(response.headers['x-resume-changed-units']).toBe('2');
    } finally { await app.close(); }
  });

  it('keeps an unplanned segment as outstanding when other segments were optimized', async () => {
    const input = payload();
    input.resumeDocument.sections[0]!.blocks[0]!.body += '\n整理产品文档。';
    input.sourceSnapshotHash = 'sha256:' + createHash('sha256').update(JSON.stringify(input.resumeDocument)).digest('hex');
    const selectedId = resumeEditingUnits(input.resumeDocument as Parameters<typeof resumeEditingUnits>[0])[0]!.unitId;
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: async (_url, init) => {
      const context = phaseInput(init);
      if (context.phase !== 'plan') return modelResponse(input, init);
      return sse({ optimizationPlan: [{ unitId: selectedId, action: 'rewrite', goal: '明确实际交付和试用反馈。' }],
        analysisItems: resumeOptimizationEmptyExample(input.sourceSnapshotHash).analysisItems, factGaps: [] });
    } });
    try {
      const response = await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input });
      expect(response.statusCode).toBe(200);
      expect(response.headers['x-resume-changed-units']).toBe('1');
      expect(response.headers['x-resume-protected-units']).toBe('1');
      expect(response.json().result.suggestions[0].afterText).toContain('整理产品文档。');
    } finally { await app.close(); }
  });

  it('reuses completed accepted results with fresh request identity', async () => {
    const input = payload(), upstream = vi.fn<typeof fetch>(async (_url, init) => modelResponse(input, init));
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    try {
      const first = await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input });
      const next = { ...input, requestId: randomUUID() };
      const second = await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: next });
      expect(second.statusCode).toBe(200);
      expect(first.json().result).toEqual(second.json().result);
      expect(second.json().clientRequestId).toBe(next.requestId);
      expect(second.headers['x-resume-result-reused']).toBe('true');
      expect(second.headers['x-resume-substantive-units']).toBe(first.headers['x-resume-substantive-units']);
      expect(upstream).toHaveBeenCalledTimes(3);
    } finally { await app.close(); }
  });

  it.each(['jd', 'facts', 'credential', 'provider', 'source'])('rechecks when %s changes', async kind => {
    let input = payload(), current = config;
    const upstream = vi.fn<typeof fetch>(async (_url, init) => modelResponse(input, init));
    const app = await buildLocalResumeApp({ loadConfig: async () => current, knowledge, fetchImpl: upstream });
    try {
      expect((await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input })).statusCode).toBe(200);
      input = { ...input, requestId: randomUUID(), resumeDocument: structuredClone(input.resumeDocument) };
      if (kind === 'jd') input.jobDescription += '负责流程验证。';
      if (kind === 'facts') input.additionalFacts.education[0]!.gpa = '3.8';
      if (kind === 'credential') current = { ...config, apiKey: 'synthetic-other-key' };
      if (kind === 'provider') current = { ...config, baseUrl: config.baseUrl + '/v1' };
      if (kind === 'source') {
        input.resumeDocument.sections[0]!.blocks[0]!.body += '整理需求说明。';
        input.sourceSnapshotHash = `sha256:${createHash('sha256').update(JSON.stringify(input.resumeDocument)).digest('hex')}`;
      }
      const response = await app.inject({ method: 'POST', url: '/api/resume/optimize', headers, payload: input });
      expect(response.statusCode).toBe(200);
      expect(response.headers['x-resume-result-reused']).toBe('false');
      expect(upstream).toHaveBeenCalledTimes(6);
    } finally { await app.close(); }
  });

  it('reads the server environment file without exposing the key', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'xcz-resume-env-'));
    const path = join(directory, '.env.resume-local');
    try {
      await writeFile(path, 'DEEPSEEK_API_KEY=synthetic-local-key\nRESUME_KNOWLEDGE_DIR="D:/岗位规则"\nRESUME_STAR_SKILL_PATH="D:/Skill/SKILL.md"\n');
      expect(await loadLocalResumeConfig(path)).toMatchObject({ apiKey: 'synthetic-local-key', model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com' });
    } finally {
      if (resolve(dirname(directory)) === resolve(tmpdir()) && basename(directory).startsWith('xcz-resume-env-')) await rm(directory, { recursive: true, force: true });
    }
  });

  it('aborts the upstream request when the browser disconnects', async () => {
    let entered!: () => void;
    let aborted!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const stopped = new Promise<void>(resolve => { aborted = resolve; });
    const upstream: typeof fetch = async (_url, init) => {
      entered();
      return new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => { aborted(); reject(new Error('synthetic cancellation')); }, { once: true });
      });
    };
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const request = httpRequest(`${app.listeningOrigin}/api/resume/optimize`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' } });
      request.on('error', () => undefined);
      request.end(JSON.stringify(payload()));
      await started;
      request.destroy();
      await stopped;
    } finally { await app.close(); }
  });
});
