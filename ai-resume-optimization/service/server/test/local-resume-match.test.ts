import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AiResumeDocument } from '@xiaochengzi/contracts/ai-scenes';
import { validateMatchRow, resolveMatchRow, resumeMatchSources } from '../src/local-resume-match.js';
import { buildLocalResumeApp, type LocalResumeConfig } from '../src/local-resume-server.js';

const document = { schemaVersion: 'resume-document-v1' as const, identity: { fullName: null, headline: null, contacts: [] }, sections: [{
  sectionId: 'section-0', sectionType: 'PROJECT' as const, title: '项目经历', blocks: [{ blockId: 'block-0', blockType: 'PROJECT' as const,
    title: '合成项目', subtitle: '开发者', dateRange: '2024–2028', location: null, body: '使用 TypeScript 完成接口开发。', bullets: [] }],
}] };
const jd = '熟悉 TypeScript；具备能源行业经验优先。';
const config: LocalResumeConfig = { port: 5190, frontendOrigin: 'http://127.0.0.1:5186', apiKey: 'synthetic-key', baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-flash', knowledgeDirectory: 'unused', skillPath: 'unused' };
const headers = { host: '127.0.0.1:5190', origin: config.frontendOrigin };
const hash = (value: unknown) => `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
const knowledge = { select: () => ({ status: 'matched' as const, revision: 'test', roles: [], instruction: '' }) };
function result() {
  return { requirements: [{ label: 'TypeScript', category: 'SKILL', priority: 'REQUIRED', jdEvidence: '熟悉 TypeScript',
    before: { status: 'MATCHED', reason: '原稿有明确开发动作。', evidence: [{ blockId: 'block-0', quote: '使用 TypeScript 完成接口开发。' }] },
    after: { status: 'MATCHED', reason: '优化稿保留开发依据。', evidence: [{ blockId: 'block-0', quote: '使用 TypeScript 完成接口开发。' }] },
  }, { label: '能源行业经验', category: 'EXPERIENCE', priority: 'PREFERRED', jdEvidence: '具备能源行业经验优先',
    before: { status: 'NOT_SHOWN', reason: '没有相关行业描述。', evidence: [] },
    after: { status: 'NOT_SHOWN', reason: '润色不增加真实行业经历。', evidence: [] },
  }] };
}
function generatedRows(value = result()) {
  const sources = resumeMatchSources(jd, document, document);
  return value.requirements.map(item => ({ label: item.label,
    category: item.category, priority: item.priority, jdSourceId: sources.jdSources.find(source => source.quote.includes(item.jdEvidence))!.sourceId,
    before: { status: item.before.status, reason: item.before.reason,
      evidenceIds: item.before.evidence.map(evidence => sources.beforeSources.find(source => source.blockId === evidence.blockId && source.quote === evidence.quote)!.sourceId) },
    after: { status: item.after.status, reason: item.after.reason,
      evidenceIds: item.after.evidence.map(evidence => sources.afterSources.find(source => source.blockId === evidence.blockId && source.quote === evidence.quote)!.sourceId) },
  }));
}
function sseContent(content: string) {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } });
}
const matchInput = () => ({ requestId: randomUUID(), jobDescription: jd, resumeDocument: document, sourceSnapshotHash: hash(document),
  optimizedDocument: document, optimizedSnapshotHash: hash(document) });
const streamHeaders = { ...headers, accept: 'application/x-ndjson' };

describe('grounded JD matching', () => {
  it('preserves preferred requirements and absence without labelling it a mismatch', () => {
    const parsed = result().requirements.map((row, i) => validateMatchRow(row, i + 1, jd, document, document));
    expect(parsed.map(item => item.id)).toEqual(['requirement-1', 'requirement-2']);
    expect(parsed[1]).toMatchObject({ priority: 'PREFERRED', before: { status: 'NOT_SHOWN', evidence: [] }, after: { status: 'NOT_SHOWN' } });
  });
  it.each(['jd', 'before-quote', 'after-quote', 'missing-block', 'mismatch-without-evidence'] as const)('rejects unsupported %s', kind => {
    const value = result();
    if (kind === 'jd') value.requirements[0]!.jdEvidence = '熟悉 Java';
    if (kind === 'before-quote') value.requirements[0]!.before.evidence[0]!.quote = '实现性能提升 50%';
    if (kind === 'after-quote') value.requirements[0]!.after.evidence[0]!.quote = '新增优化稿中不存在的引用';
    if (kind === 'missing-block') value.requirements[0]!.before.evidence[0]!.blockId = 'missing';
    if (kind === 'mismatch-without-evidence') value.requirements[1]!.before.status = 'MISMATCH';
    expect(() => value.requirements.map((row, i) => validateMatchRow(row, i + 1, jd, document, document))).toThrow();
  });
  it('does not allow a hard factual conflict to turn green after rewriting', () => {
    const value = result();
    value.requirements[0]!.category = 'HARD';
    value.requirements[0]!.before.status = 'MISMATCH';
    expect(() => value.requirements.map((row, i) => validateMatchRow(row, i + 1, jd, document, document))).toThrow();
  });

  it('resolves evidence from source IDs without trusting model-retyped quotes', () => {
    const sources = resumeMatchSources(jd, document, document);
    const original = sources.beforeSources.find(item => item.quote === document.sections[0]!.blocks[0]!.body)!;
    const optimized = sources.afterSources.find(item => item.quote === original.quote)!;
    const generated = { requirements: [{ label: 'TypeScript', category: 'SKILL', priority: 'REQUIRED', jdSourceId: sources.jdSources[0]!.sourceId,
      before: { status: 'MATCHED', reason: '有明确使用依据。', evidenceIds: [original.sourceId] },
      after: { status: 'MATCHED', reason: '原有依据保持。', evidenceIds: [optimized.sourceId] } }] };
    const parsed = resolveMatchRow(generated.requirements[0], 1, sources, jd, document, document);
    expect(parsed.before.evidence).toEqual([{ blockId: 'block-0', quote: original.quote }]);
    expect(parsed.jdEvidence).toBe(sources.jdSources[0]!.quote);
    generated.requirements[0]!.after.evidenceIds = [original.sourceId];
    expect(() => resolveMatchRow(generated.requirements[0], 1, sources, jd, document, document)).toThrow();
  });

  it('keeps wrapped responsibilities verbatim and separates numbered requirements', () => {
    const line = '6.跟踪竞品，结合公司\n业务提出方案并推动验证'
    const posted = '5.建立监控体系\n' + line + '\n任职要求:\n1.本科及以上学历'
    expect(resumeMatchSources(posted, document, document).jdSources.map(item => item.quote)).toContain(line)
  })

  it('indexes education and title facts when a block has no body', () => {
    const emptyBody: AiResumeDocument = structuredClone(document);
    emptyBody.sections[0]!.blocks[0]!.body = null;
    const sources = resumeMatchSources(jd, emptyBody, emptyBody);
    expect(sources.beforeSources.map(item => item.quote)).toEqual(['合成项目', '开发者', '2024–2028']);
  });
  it('binds both snapshots and caches only validated matching in memory', async () => {
    const upstream = vi.fn<typeof fetch>(async () => sseContent(JSON.stringify({ requirements: generatedRows() })));
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    const input = { requestId: randomUUID(), jobDescription: jd, resumeDocument: document, sourceSnapshotHash: hash(document),
      optimizedDocument: document, optimizedSnapshotHash: hash(document) };
    try {
      const response = await app.inject({ method: 'POST', url: '/api/resume/match', headers, payload: input });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ requestId: input.requestId, sourceSnapshotHash: hash(document), optimizedSnapshotHash: hash(document),
        requirements: [expect.objectContaining({ id: 'requirement-1' }), expect.objectContaining({ priority: 'PREFERRED' })] });
      expect(response.headers['cache-control']).toBe('no-store');
      const nextId = randomUUID();
      const cached = await app.inject({ method: 'POST', url: '/api/resume/match', headers, payload: { ...input, requestId: nextId } });
      expect(cached.json().requestId).toBe(nextId);
      expect(upstream).toHaveBeenCalledTimes(1);
      const stale = await app.inject({ method: 'POST', url: '/api/resume/match', headers, payload: { ...input, optimizedSnapshotHash: `sha256:${'a'.repeat(64)}` } });
      expect(stale.statusCode).toBe(409);
      expect(upstream).toHaveBeenCalledTimes(1);
    } finally { await app.close(); }
  });
  it('requires the same local origin policy as optimization', async () => {
    const upstream = vi.fn<typeof fetch>();
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    try {
      const response = await app.inject({ method: 'POST', url: '/api/resume/match', headers: { host: '127.0.0.1:5190', origin: 'https://other.example' }, payload: {} });
      expect(response.statusCode).toBe(403);
      expect(upstream).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('repairs only failed positions, protects accepted evidence and preserves the original order', async () => {
    const [first, second] = generatedRows();
    const third = { ...second!, label: '行业项目' };
    const broken = { ...first!, after: { ...first!.after, evidenceIds: ['b-0'] } };
    const responses = [
      [broken, second, { ...third, jdSourceId: 'unknown' }],
      [{ position: 3, requirement: third }, { position: 2, requirement: third }, { position: 1, requirement: broken }],
      [{ position: 1, requirement: first }],
    ];
    const upstream = vi.fn<typeof fetch>(async () => sseContent(JSON.stringify({ requirements: responses.shift() })));
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    try {
      const response = await app.inject({ method: 'POST', url: '/api/resume/match', headers: streamHeaders, payload: matchInput() });
      const events = response.body.trim().split('\n').map(line => JSON.parse(line));
      expect(events.slice(0, -1)).toEqual([{ type: 'repair', attempt: 1 }, { type: 'repair', attempt: 2 }]);
      expect(events.at(-1).result.requirements.map((row: { id: string; label: string }) => [row.id, row.label]))
        .toEqual([['requirement-1', first!.label], ['requirement-2', second!.label], ['requirement-3', third.label]]);
      const inputs = upstream.mock.calls.map(([, init]) => JSON.parse(JSON.parse(String(init!.body)).messages[1].content));
      expect(inputs[1].repair.pending.map((row: { position: number }) => row.position)).toEqual([1, 3]);
      expect(inputs[1].repair.pending[0].reason).toContain('after.evidenceIds');
      expect(inputs[2].repair.pending.map((row: { position: number }) => row.position)).toEqual([1]);
      const cached = await app.inject({ method: 'POST', url: '/api/resume/match', headers, payload: matchInput() });
      expect(cached.json().requirements).toEqual(events.at(-1).result.requirements);
      expect(upstream).toHaveBeenCalledTimes(3);
    } finally { await app.close(); }
  });

  it('caps recovery at two repairs and a manual retry starts clean after exhaustion', async () => {
    const [first, second] = generatedRows();
    const attempts = [
      JSON.stringify({ requirements: [{ ...first, after: first!.before }, second] }), 'invalid JSON',
      JSON.stringify({ requirements: [] }), JSON.stringify({ requirements: [first, second] }),
    ];
    const upstream = vi.fn<typeof fetch>(async () => sseContent(attempts.shift()!));
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    try {
      const failed = await app.inject({ method: 'POST', url: '/api/resume/match', headers, payload: matchInput() });
      expect(failed.statusCode).toBe(502);
      expect(failed.json().error).toMatchObject({ code: 'RESUME_MATCH_INVALID', message: expect.stringContaining('两次') });
      expect(upstream).toHaveBeenCalledTimes(3);
      const next = await app.inject({ method: 'POST', url: '/api/resume/match', headers, payload: matchInput() });
      expect(next.json().requirements).toHaveLength(2);
      expect(upstream).toHaveBeenCalledTimes(4);
    } finally { await app.close(); }
  });

  it('regenerates a malformed envelope, then finishes as soon as evidence validates', async () => {
    const upstream = vi.fn<typeof fetch>().mockResolvedValueOnce(sseContent('invalid JSON'))
      .mockResolvedValueOnce(sseContent(JSON.stringify({ requirements: generatedRows() })));
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    try {
      const response = await app.inject({ method: 'POST', url: '/api/resume/match', headers, payload: matchInput() });
      expect(response.json().requirements).toHaveLength(2);
      expect(upstream).toHaveBeenCalledTimes(2);
    } finally { await app.close(); }
  });

  it('cancels an in-flight repair on disconnect and makes no further model call', async () => {
    const stopped = Promise.withResolvers<void>();
    const upstream = vi.fn<typeof fetch>().mockResolvedValueOnce(sseContent('invalid JSON')).mockImplementation(async (_, init) => {
      await new Promise<void>(resolve => {
        if (init!.signal!.aborted) resolve();
        else init!.signal!.addEventListener('abort', () => resolve(), { once: true });
      });
      stopped.resolve();
      throw new Error('cancelled');
    });
    const app = await buildLocalResumeApp({ loadConfig: async () => config, knowledge, fetchImpl: upstream });
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const abort = new AbortController();
    try {
      const res = await fetch(url + '/api/resume/match', { method: 'POST', signal: abort.signal,
        headers: { origin: config.frontendOrigin, accept: streamHeaders.accept, 'content-type': 'application/json' },
        body: JSON.stringify(matchInput()) });
      const reader = res.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('"attempt":1');
      abort.abort();
      await stopped.promise;
      expect(upstream).toHaveBeenCalledTimes(2);
    } finally { abort.abort(); await app.close(); }
  });
});
