import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { generateGreetingText } from '../src/local-greeting.js';
import {
  buildLocalResumeApp,
  type LocalResumeConfig,
} from '../src/local-resume-server.js';

const config: LocalResumeConfig = {
  port: 5190,
  frontendOrigin: 'http://127.0.0.1:5186',
  apiKey: 'synthetic-key',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-flash',
  knowledgeDirectory: 'unused',
  skillPath: 'unused',
};
const headers = { host: '127.0.0.1:5190', origin: config.frontendOrigin };
const knowledge = {
  select: () => ({
    status: 'matched' as const,
    revision: 'test',
    roles: [],
    instruction: '',
  }),
};
function payload() {
  const resumeDocument = {
    schemaVersion: 'resume-document-v1',
    identity: {
      fullName: '合成候选人',
      headline: null as string | null,
      contacts: [],
    },
    sections: [
      {
        sectionId: 'projects',
        sectionType: 'PROJECT',
        title: '项目经历',
        blocks: [
          {
            blockId: 'project-1',
            blockType: 'PROJECT',
            title: '报名项目',
            subtitle: null,
            dateRange: null,
            location: null,
            body: '参与报名原型设计。',
            bullets: [],
          },
        ],
      },
    ],
  };
  return {
    requestId: randomUUID(),
    company: '合成企业',
    title: '产品实习生',
    instructions: '语气自然',
    templateName: 'AI 产品',
    greetingTemplate: '您好，我希望了解{company}的岗位。',
    jobDescription: '产品实习生，参与原型设计和测试。',
    resumeDocument,
    sourceSnapshotHash: `sha256:${createHash('sha256').update(JSON.stringify(resumeDocument)).digest('hex')}`,
  };
}
function sse(value: unknown) {
  return new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(value) }, finish_reason: null }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } },
  );
}
describe('resume-based first greeting', () => {
  it('uses the existing server model and returns a snapshot-bound draft', async () => {
    const input = payload();
    const upstream = vi.fn<typeof fetch>(async (_url, init) => {
      const request = JSON.parse(init!.body as string);
      expect(request.model).toBe(config.model);
      expect(JSON.parse(request.messages[1].content)).toMatchObject({
        company: input.company,
        resumeDocument: input.resumeDocument,
        templateName: input.templateName,
      });
      expect(JSON.parse(request.messages[1].content)).not.toHaveProperty(
        'instructions',
      );
      return sse({
        text: '您好，我参与过报名原型设计，希望进一步了解贵公司的产品实习岗位。',
      });
    });
    const app = await buildLocalResumeApp({
      loadConfig: async () => config,
      knowledge,
      fetchImpl: upstream,
    });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/resume/greeting',
        headers,
        payload: input,
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        requestId: input.requestId,
        sourceSnapshotHash: input.sourceSnapshotHash,
        text: expect.stringContaining('报名原型'),
      });
      expect(response.body).not.toContain(config.apiKey);
      expect(upstream).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
  it('rejects changed snapshots and untrusted origins before calling the model', async () => {
    const upstream = vi.fn<typeof fetch>();
    const app = await buildLocalResumeApp({
      loadConfig: async () => config,
      knowledge,
      fetchImpl: upstream,
    });
    try {
      const input = payload();
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/resume/greeting',
            headers,
            payload: {
              ...input,
              sourceSnapshotHash: `sha256:${'a'.repeat(64)}`,
            },
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/resume/greeting',
            headers: { ...headers, origin: 'https://untrusted.test' },
            payload: input,
          })
        ).statusCode,
      ).toBe(403);
      expect(upstream).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
  for (const output of [
    { text: '' },
    { text: '字'.repeat(501) },
    { text: '您好', send: true },
  ]) {
    it('rejects malformed or oversized generated drafts', async () => {
      const app = await buildLocalResumeApp({
        loadConfig: async () => config,
        knowledge,
        fetchImpl: async () => sse(output),
      });
      try {
        expect(
          (
            await app.inject({
              method: 'POST',
              url: '/api/resume/greeting',
              headers,
              payload: payload(),
            })
          ).statusCode,
        ).toBe(502);
      } finally {
        await app.close();
      }
    });
  }
});

describe('resume-direction greeting templates', () => {
  for (const direction of ['Agent开发', '软件测试', '用户运营', 'AI产品经理']) {
    it(`loads STAR guidance and passes the declared ${direction} resume direction`, async () => {
      const input = { ...payload(), mode: 'template', wordCount: 60 };
      input.resumeDocument.identity.headline = direction;
      input.sourceSnapshotHash = `sha256:${createHash('sha256').update(JSON.stringify(input.resumeDocument)).digest('hex')}`;
      const reference = {
        select: vi.fn(() => ({
          status: 'matched' as const,
          revision: 'skill-v1',
          roles: [],
          instruction: 'STAR合成岗位规则：突出个人行动和已有产物。',
        })),
      };
      const upstream = vi.fn<typeof fetch>(async (_url, init) => {
        const request = JSON.parse(init!.body as string);
        expect(request.messages[0].content).toContain('STAR合成岗位规则');
        expect(request.messages[0].content).toContain('测试方向重点');
        expect(request.messages[0].content).toContain('开发方向重点');
        expect(request.messages[0].content).toContain('运营方向重点');
        expect(request.messages[0].content).toContain('上限60字');
        expect(JSON.parse(request.messages[1].content)).toMatchObject({
          wordCount: 60,
          mode: 'template',
          resumeDocument: input.resumeDocument,
        });
        return sse({
          highlights: ['参与报名原型设计'],
        });
      });
      const app = await buildLocalResumeApp({
        loadConfig: async () => config,
        knowledge: reference,
        fetchImpl: upstream,
      });
      try {
        const response = await app.inject({
          method: 'POST',
          url: '/api/resume/greeting',
          headers,
          payload: input,
        });
        expect(response.statusCode).toBe(200);
        expect(reference.select).toHaveBeenCalledWith(direction);
        expect(response.json().text).toContain('{job_title}');
        expect(upstream).toHaveBeenCalledTimes(1);
      } finally {
        await app.close();
      }
    });
  }
  for (const wordCount of [40, 50, 55, 70, 280, 500, '60']) {
    it(`rejects invalid word-count choice ${wordCount} before model invocation`, async () => {
      const upstream = vi.fn<typeof fetch>();
      const app = await buildLocalResumeApp({
        loadConfig: async () => config,
        knowledge,
        fetchImpl: upstream,
      });
      try {
        const response = await app.inject({
          method: 'POST',
          url: '/api/resume/greeting',
          headers,
          payload: { ...payload(), mode: 'template', wordCount },
        });
        expect(response.statusCode).toBe(422);
        expect(upstream).not.toHaveBeenCalled();
      } finally {
        await app.close();
      }
    });
  }
  for (const output of [
    { highlights: ['字'.repeat(51)] },
    { text: '您好，参与报名原型设计，希望进一步交流。' },
  ]) {
    it('rejects unusable model fragments after bounded correction', async () => {
      const app = await buildLocalResumeApp({
        loadConfig: async () => config,
        knowledge,
        fetchImpl: async () => sse(output),
      });
      try {
        const response = await app.inject({
          method: 'POST',
          url: '/api/resume/greeting',
          headers,
          payload: { ...payload(), mode: 'template', wordCount: 60 },
        });
        expect(response.statusCode).toBe(502);
        expect(response.json().error.code).toBe('GREETING_INVALID');
      } finally {
        await app.close();
      }
    });
  }
});

describe('automatic greeting correction', () => {
  for (const first of [
    { highlights: ['字'.repeat(90)] },
    { highlights: ['{job_title}'] },
    { greeting: '不符合JSON字段契约' },
  ]) {
    it('corrects length, placeholder and structure without asking for another click', async () => {
      const input = { ...payload(), mode: 'template', wordCount: 60 };
      let calls = 0;
      const valid =
        '您好，我对贵公司的{job_title}岗位很感兴趣。参与报名原型设计。希望有机会进一步沟通。';
      const upstream = vi.fn<typeof fetch>(async (_url, init) => {
        calls++;
        const request = JSON.parse(init!.body as string);
        if (calls === 2) {
          expect(request.messages[0].content).toContain('STAR');
          expect(
            JSON.parse(request.messages[1].content).resumeDocument,
          ).toEqual(input.resumeDocument);
          expect(request.messages.at(-1).content).toContain('最多21字');
          expect(request.messages.at(-1).content).toContain(
            '保留原有事实和责任范围',
          );
        }
        return sse(calls === 1 ? first : { highlights: ['参与报名原型设计'] });
      });
      const app = await buildLocalResumeApp({
        loadConfig: async () => config,
        knowledge,
        fetchImpl: upstream,
      });
      try {
        const response = await app.inject({
          method: 'POST',
          url: '/api/resume/greeting',
          headers,
          payload: input,
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({
          text: valid,
          sourceSnapshotHash: input.sourceSnapshotHash,
        });
        expect(upstream).toHaveBeenCalledTimes(2);
      } finally {
        await app.close();
      }
    });
  }
  it('bounds automatic correction and never returns an over-limit draft as success', async () => {
    const upstream = vi.fn<typeof fetch>(async () =>
      sse({ highlights: ['字'.repeat(90)] }),
    );
    const app = await buildLocalResumeApp({
      loadConfig: async () => config,
      knowledge,
      fetchImpl: upstream,
    });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/resume/greeting',
        headers,
        payload: { ...payload(), mode: 'template', wordCount: 60 },
      });
      expect(response.statusCode).toBe(502);
      expect(response.json().error.message).toContain('自动压缩后仍超过60字');
      expect(upstream).toHaveBeenCalledTimes(3);
    } finally {
      await app.close();
    }
  });
  it('cancels before issuing correction calls and discards late responses', async () => {
    const controller = new AbortController();
    const generate = vi.fn(async () => {
      controller.abort();
      return JSON.stringify({ highlights: ['字'.repeat(90)] });
    });
    await expect(
      generateGreetingText({
        generate,
        messages: [],
        wordCount: 60,
        templateMode: true,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(generate).toHaveBeenCalledTimes(1);
  });
});

for (const wordCount of [60, 260]) {
  it(`assembles complete model highlights within ${wordCount} characters with an application-owned job placeholder`, async () => {
    const longFact =
      '在课程项目中梳理报名流程并制作原型，组织用户进行任务测试，记录用户反馈并整理修改清单，结合反馈继续调整报名字段和提交反馈的原型设计';
    const input = { ...payload(), mode: 'template', wordCount };
    input.resumeDocument.sections[0]!.blocks[0]!.body =
      longFact + '。参与报名原型设计。';
    input.sourceSnapshotHash = `sha256:${createHash('sha256').update(JSON.stringify(input.resumeDocument)).digest('hex')}`;
    const upstream = vi.fn<typeof fetch>(async () =>
      sse({ highlights: [longFact, '参与报名原型设计'] }),
    );
    const app = await buildLocalResumeApp({
      loadConfig: async () => config,
      knowledge,
      fetchImpl: upstream,
    });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/resume/greeting',
        headers,
        payload: input,
      });
      expect(response.statusCode).toBe(200);
      const text = response.json().text;
      expect(Array.from(text.replace(/\s/gu, '')).length).toBeLessThanOrEqual(
        wordCount,
      );
      expect(text).toContain('{job_title}');
      expect(text).toContain('参与报名原型设计。');
      if (wordCount === 60) expect(text).not.toContain(longFact);
      else expect(text).toContain(longFact);
      expect(upstream).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
}
