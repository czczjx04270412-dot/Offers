import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AiResumeDocument } from '@xiaochengzi/contracts/ai-scenes';
import { parseGeneratedResumeMatch, parseResumeMatch, resumeMatchSources } from '../src/local-resume-match.js';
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
function sse(value: unknown) {
  const sources = resumeMatchSources(jd, document, document);
  const generated = { requirements: (value as ReturnType<typeof result>).requirements.map(item => ({ label: item.label,
    category: item.category, priority: item.priority, jdSourceId: sources.jdSources.find(source => source.quote.includes(item.jdEvidence))!.sourceId,
    before: { status: item.before.status, reason: item.before.reason,
      evidenceIds: item.before.evidence.map(evidence => sources.beforeSources.find(source => source.blockId === evidence.blockId && source.quote === evidence.quote)!.sourceId) },
    after: { status: item.after.status, reason: item.after.reason,
      evidenceIds: item.after.evidence.map(evidence => sources.afterSources.find(source => source.blockId === evidence.blockId && source.quote === evidence.quote)!.sourceId) },
  })) };
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(generated) }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } });
}

describe('grounded JD matching', () => {
  it('preserves preferred requirements and absence without labelling it a mismatch', () => {
    const parsed = parseResumeMatch(JSON.stringify(result()), jd, document, document);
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
    expect(() => parseResumeMatch(JSON.stringify(value), jd, document, document)).toThrow();
  });
  it('does not allow a hard factual conflict to turn green after rewriting', () => {
    const value = result();
    value.requirements[0]!.category = 'HARD';
    value.requirements[0]!.before.status = 'MISMATCH';
    expect(() => parseResumeMatch(JSON.stringify(value), jd, document, document)).toThrow();
  });

  it('resolves evidence from source IDs without trusting model-retyped quotes', () => {
    const sources = resumeMatchSources(jd, document, document);
    const original = sources.beforeSources.find(item => item.quote === document.sections[0]!.blocks[0]!.body)!;
    const optimized = sources.afterSources.find(item => item.quote === original.quote)!;
    const generated = { requirements: [{ label: 'TypeScript', category: 'SKILL', priority: 'REQUIRED', jdSourceId: sources.jdSources[0]!.sourceId,
      before: { status: 'MATCHED', reason: '有明确使用依据。', evidenceIds: [original.sourceId] },
      after: { status: 'MATCHED', reason: '原有依据保持。', evidenceIds: [optimized.sourceId] } }] };
    const parsed = parseGeneratedResumeMatch(JSON.stringify(generated), jd, document, document);
    expect(parsed[0]!.before.evidence).toEqual([{ blockId: 'block-0', quote: original.quote }]);
    expect(parsed[0]!.jdEvidence).toBe(sources.jdSources[0]!.quote);
    generated.requirements[0]!.after.evidenceIds = [original.sourceId];
    expect(() => parseGeneratedResumeMatch(JSON.stringify(generated), jd, document, document)).toThrow();
  });

  it('indexes education and title facts when a block has no body', () => {
    const emptyBody: AiResumeDocument = structuredClone(document);
    emptyBody.sections[0]!.blocks[0]!.body = null;
    const sources = resumeMatchSources(jd, emptyBody, emptyBody);
    expect(sources.beforeSources.map(item => item.quote)).toEqual(['合成项目', '开发者', '2024–2028']);
  });
  it('binds both snapshots and caches only validated matching in memory', async () => {
    const upstream = vi.fn<typeof fetch>(async () => sse(result()));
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
});
