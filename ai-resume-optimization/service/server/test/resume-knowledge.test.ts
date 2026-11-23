import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractResumeJobDescription, LocalResumeKnowledge } from '../src/chat/resume-knowledge.js';

const fixtures = [
  { prefix: 'OPS', fileName: '运营岗位简历优化规则.md', direction: '用户运营', signals: '社群、触达、转化、复盘',
    titles: ['业务目标', '个人职责', '运营动作', '数据转化口径', '漏斗环节', '归因', '交付产物', '分析工具', '复盘改进', '经历排序'] },
  { prefix: 'DEV', fileName: '开发岗位简历优化规则.md', direction: '前端开发', signals: 'React、组件、浏览器、接口',
    titles: ['项目问题', '个人模块', '技术选择', '故障修复', '性能测量', '测试验证', '交付阶段', '技能深度', '项目产物', 'AI 评测'] },
  { prefix: 'PM', fileName: '产品岗位简历优化规则.md', direction: '用户体验产品', signals: '访谈、原型、需求、验收',
    titles: ['用户问题', '需求依据', '方案取舍', '业务规则', '文档用途', '个人分工', '原型验证', '指标归因', '产品工具', 'AI 任务'] },
];

let directory: string;
let skillPath: string;
let knowledge: LocalResumeKnowledge;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'xcz-resume-knowledge-'));
  skillPath = join(directory, 'SKILL.md');
  await copyFile(new URL('../../knowledge/roles/direction-rubrics.json', import.meta.url), join(directory, 'direction-rubrics.json'));
  await Promise.all(fixtures.map(fixture => writeFile(join(directory, fixture.fileName), document(fixture), 'utf8')));
  await writeFile(skillPath, [
    '## 事实底稿与 JD 映射\n记录事实来源。',
    '## 用 STAR 检查每段经历\nSituation、Task、Action、Result。',
    '## 形成具体优化点并改写\n缺少事实时形成追问。',
    '## 交付前核对\n核对个人职责与结果。',
  ].join('\n\n'), 'utf8');
  await mkdir(join(directory, 'references'));
  await writeFile(join(directory, 'references', 'star-method.md'), [
    '## 如何在简历中使用\n复用上下文并压缩重复。',
    '## 三类岗位如何分别强调\n开发强调实现、问题与验证。',
    '## 信息缺失时的检查\n已有产物可作为结果。',
    '## 合成案例\nSYNTHETIC_CASE_MUST_NOT_ENTER',
  ].join('\n\n'));
  knowledge = await LocalResumeKnowledge.load({ directory, skillPath });
});

afterAll(async () => {
  if (directory && resolve(dirname(directory)) === resolve(tmpdir()) && basename(directory).startsWith('xcz-resume-knowledge-')) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe('local resume role knowledge', () => {
  it('uses the explicit role and direction even without a job description', () => {
    const selection = knowledge.forDirection('development', 'frontend');
    expect(selection?.guidance[0]).toContain('前端开发');
    expect(selection?.ruleCards.map(item => item.id)).toEqual(['DEV-01', 'DEV-02', 'DEV-03', 'DEV-04', 'DEV-06', 'DEV-07']);
    expect(selection?.ruleCards.every(item => item.id.startsWith('DEV-'))).toBe(true);
    expect(knowledge.forDirection('product', 'frontend')).toBeUndefined();
  });

  it('gives all selectable directions distinct, version-pinned dimensions and only their referenced rule cards', async () => {
    const { resumeDirections } = await import('../../../../agent-learning/src/lib/resume-directions.mjs');
    expect(resumeDirections).toHaveLength(20);
    const scopes = resumeDirections.map(({ id, role, label }) => {
      const selection = knowledge.forDirection(role, id)!;
      expect(selection.guidance).toHaveLength(4);
      expect(selection.dimensions.reduce((sum, dimension) => sum + dimension.weight, 0)).toBe(100);
      expect(selection.guidance[0]).toContain(label);
      expect(selection.revision).toBe(knowledge.revision);
      expect(new Set(selection.ruleCards.map(rule => rule.id))).toEqual(new Set(selection.dimensions.flatMap(item => item.ruleIds)));
      return JSON.stringify(selection.dimensions);
    });
    expect(new Set(scopes).size).toBe(20);
    expect(knowledge.forDirection('development', 'agent')?.dimensions[1]?.evidence).toContain('执行条件');
    expect(knowledge.forDirection('development', 'agent')?.dimensions[2]?.fullEvidence).toHaveLength(3);
    expect(knowledge.forDirection('development', 'ai-development')?.dimensions[1]?.evidence).toContain('检索');
  });

  it('routes exact JD quotes individually and leaves training-data and availability checks to the JD itself', () => {
    const jd = '大模型产品实习生\n参与训练数据平台的数据质量分析。\n开展竞品追踪与行业调研。\n每周到岗五天。\n负责撰写 PRD，说明业务规则。';
    const quotes = ['数据质量分析。', '开展竞品追踪与行业调研', '每周到岗五天', '负责撰写 PRD，说明业务规则。', '简历里写了 RAG'];
    const selected = knowledge.select(jd, quotes);
    expect(selected.jobScopes).toEqual([
      { quote: quotes[0], ruleIds: [] },
      { quote: quotes[1], ruleIds: ['PM-02', 'PM-03'] },
      { quote: quotes[2], ruleIds: [] },
      { quote: quotes[3], ruleIds: ['PM-04', 'PM-05'] },
    ]);
    expect(selected.ruleCards?.map(rule => rule.id)).toEqual(['PM-02', 'PM-03', 'PM-04', 'PM-05']);
  });

  it.each([
    ['运营实习生\n负责社群触达、报名转化与复盘', 'operations', 'OPS-04'],
    ['前端开发实习生\n使用 React 开发组件，并开展性能测量', 'development', 'DEV-05'],
    ['产品实习生\n参与用户访谈、需求和原型验收，说明方案取舍', 'product', 'PM-02'],
  ])('selects the role and relevant rule from %s', (jd, role, rule) => {
    const selected = knowledge.select(jd);
    expect(selected.status).toBe('matched');
    expect(selected.roles.map(item => item.id)).toEqual([role]);
    expect(selected.roles[0]?.ruleIds).toContain(rule);
    expect(selected.instruction).toContain('Situation、Task、Action、Result');
    expect(selected.instruction).toContain('https://example.test/');
    expect(selected.instruction).not.toContain('SYNTHETIC_CASE_MUST_NOT_ENTER');
  });

  it('keeps product operations in the operations family', () => {
    expect(knowledge.select('产品运营实习生\n负责社群触达与功能推广').roles.map(role => role.id)).toEqual(['operations']);
  });

  it.each([
    '产品实习生，负责用户访谈、原型设计，与开发团队协作',
    '软件产品经理（开发者工具方向）\n负责原型与用户访谈',
    'Growth Product Manager, customer research and experiments',
  ])('separates a single-line job title from collaboration requirements in %s', (jd) => {
    const selected = knowledge.select(jd);
    expect(selected.status).toBe('matched');
    expect(selected.roles.map(role => role.id)).toEqual(['product']);
  });

  it('selects from task signals when the title is absent', () => {
    expect(knowledge.select('参与用户访谈、需求整理和原型验收').roles.map(role => role.id)).toEqual(['product']);
  });

  it.each([
    '职位详情\nGolang Java C++ SpringCloud Redis Spring Python\n你将参与 AI Agent 设计与开发，完成 Prompt、Skill/Tool 开发、接口调试和工作流研发。与业务、产品团队协作。',
    '职位详情\n公司介绍\n职位名称：AI Agent 开发实习生\n参与开发调试，与产品团队协作。',
  ])('recognizes development duties after copied job-platform headers', jd => {
    const selected = knowledge.select(jd);
    expect(selected.roles.map(role => role.id)).toEqual(['development']);
    expect(selected.roles[0]!.ruleIds).toContain('DEV-10');
    expect(selected.roles[0]!.ruleIds).not.toContain('DEV-05');
    expect(selected.instruction).toContain('复用上下文并压缩重复');
    expect(selected.instruction).not.toContain('SYNTHETIC_CASE_MUST_NOT_ENTER');
  });

  it('uses direction keywords to recognize a short Chinese rule term', () => {
    expect(knowledge.select('运营实习生，负责复盘').roles[0]?.ruleIds).toContain('OPS-09');
  });

  it('retains metric definitions when operations also requires execution and review', () => {
    const selected = knowledge.select('运营实习生，负责社群触达、报名转化和活动复盘');
    expect(selected.roles[0]?.ruleIds).toEqual(expect.arrayContaining(['OPS-04', 'OPS-09']));
  });

  it.each(['前端开发实习生，负责接口开发', '产品实习生，负责用户访谈和原型'])('keeps AI-specific rules conditional for %s', (jd) => {
    expect(knowledge.select(jd).roles.flatMap(role => role.ruleIds)).not.toEqual(expect.arrayContaining(['DEV-10']));
    expect(knowledge.select(jd).roles.flatMap(role => role.ruleIds)).not.toEqual(expect.arrayContaining(['PM-10']));
  });

  it('includes AI evaluation rules for a relevant RAG role', () => {
    expect(knowledge.select('AI 应用开发实习生，负责 RAG 评测').roles[0]?.ruleIds).toContain('DEV-10');
  });

  it('marks mixed job titles as ambiguous', () => {
    const selected = knowledge.select('运营与产品实习生');
    expect(selected.status).toBe('ambiguous');
    expect(selected.roles.map(role => role.id)).toEqual(['operations', 'product']);
  });

  it.each([[null, 'missing-jd'], ['', 'missing-jd'], ['审计实习生\n检查凭证与审计底稿', 'unmatched']] as const)(
    'keeps a general evidence-based method for %s', (jd, status) => {
      const selected = knowledge.select(jd);
      expect(selected.status).toBe(status);
      expect(selected.roles).toEqual([]);
      expect(selected.instruction).toContain('STAR');
      expect(selected.instruction).not.toContain('OPS-01');
    });

  it('uses only the explicit JD when a resume contains a different job history', () => {
    const messages = [{ role: 'user' as const, content: JSON.stringify({
      resume: { experience: '曾任产品经理，开展用户访谈和原型验收。PRIVATE_RESUME_SENTINEL' },
      jobDescription: '后端开发实习生\n负责接口和数据一致性',
    }) }];
    const instruction = knowledge.instructionFor(messages);
    expect(instruction).toContain('ROLE-DEV');
    expect(instruction).not.toContain('ROLE-PM');
    expect(instruction).not.toContain('PRIVATE_RESUME_SENTINEL');
  });

  it('returns independent selections with a stable source revision', () => {
    const selected = knowledge.select('运营实习生');
    selected.roles[0]!.ruleIds.length = 0;
    expect(knowledge.select('运营实习生').roles[0]?.ruleIds).toEqual([]);
    expect(knowledge.select('产品实习生').revision).toBe(selected.revision);
    expect(selected.revision).toMatch(/^[a-f0-9]{64}$/u);
  });

  it('rejects incomplete rule files instead of loading a partial rule set', async () => {
    const path = join(directory, fixtures[0]!.fileName);
    const original = await readFile(path, 'utf8');
    try {
      await writeFile(path, original.replace('### OPS-10', '### OPS-09'), 'utf8');
      await expect(LocalResumeKnowledge.load({ directory, skillPath })).rejects.toThrow('ten ordered rules');
    } finally { await writeFile(path, original, 'utf8'); }
  });

  it('reports unavailable local files', async () => {
    await expect(LocalResumeKnowledge.load({ directory, skillPath: join(directory, 'missing.md') })).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('explicit JD extraction', () => {
  it.each([
    ['岗位要求：前端开发实习生\n负责 React\n简历：产品经理经历', '前端开发实习生\n负责 React'],
    ['## JD\n产品实习生\n用户访谈\n## Resume\n开发经历', '产品实习生\n用户访谈'],
    ['**Job Description**: Operations intern\n社群触达\n**Resume**: Software engineer', 'Operations intern\n社群触达'],
  ])('extracts the JD section from %s', (content, expected) => {
    expect(extractResumeJobDescription([{ role: 'user', content }])).toBe(expected);
  });

  it('prefers the latest explicit user JD and ignores assistant content', () => {
    expect(extractResumeJobDescription([
      { role: 'user', content: JSON.stringify({ jobDescription: '运营实习生' }) },
      { role: 'assistant', content: JSON.stringify({ jobDescription: '产品实习生' }) },
      { role: 'user', content: JSON.stringify({ jobDescription: '开发实习生' }) },
    ])).toBe('开发实习生');
  });

  it('treats a resume-only message as missing JD', () => {
    expect(extractResumeJobDescription([{ role: 'user', content: '曾任产品经理，熟悉原型、访谈、需求。' }])).toBeNull();
  });
});

function document(fixture: typeof fixtures[number]): string {
  const rules = fixture.titles.map((title, index) => `### ${fixture.prefix}-${String(index + 1).padStart(2, '0')} ${title}\n\n`
    + ['适用', '触发信号', '优化动作', '事实依据', '追问', '完成判断'].map(field => `- **${field}** ${title}的事实。`).join('\n')).join('\n\n');
  return [
    `# 岗位规则\n\n| 文档编号 | ROLE-${fixture.prefix} |\n| 版本与日期 | 1.0 · 2026-11-04 |`,
    `## 2. 方向\n\n| 方向 | JD 识别线索 | 证据 | 结果 |\n| --- | --- | --- | --- |\n| ${fixture.direction} | ${fixture.signals} | 本人动作 | 已知结果 |`,
    '## 3. 事实\n\n保留事实来源和确认状态。',
    `## 4. 规则\n\n${rules}`,
    '## 5. 指标\n\n核对时间和分母。',
    '## 6. 案例\n\nSYNTHETIC_CASE_MUST_NOT_ENTER',
    `## 10. 来源\n\n[来源](https://example.test/${fixture.prefix})`,
  ].join('\n\n');
}
