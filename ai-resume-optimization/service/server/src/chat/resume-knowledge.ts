import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AiSceneMessage } from '@xiaochengzi/contracts/ai-scenes';
import { jdQuotes, jdWikiRuleIds } from './resume-jd-wiki.js';

const roleDefinitions = [
  { id: 'operations', prefix: 'OPS', label: '运营', fileName: '运营岗位简历优化规则.md',
    title: /运营|\boperations?\b|\bmarketing\b|\bgrowth\s+(?:intern|operations?)\b/iu },
  { id: 'development', prefix: 'DEV', label: '开发', fileName: '开发岗位简历优化规则.md',
    title: /开发|工程师|前端|后端|全栈|\bdeveloper\b|\bengineer\b|\bsoftware\s+(?:intern|development)\b|\b(?:front|back)[ -]?end\b|\bfull[ -]?stack\b/iu },
  { id: 'product', prefix: 'PM', label: '产品', fileName: '产品岗位简历优化规则.md',
    title: /产品(?:经理|助理|实习|岗|设计)|产品$|\bproduct\s+(?:manager|intern|management)\b|\bapm\b/iu },
] as const;

export interface ResumeKnowledgeOptions {
  directory: string;
  skillPath: string;
}

interface KnowledgeRule {
  id: string;
  title: string;
  content: string;
}

interface KnowledgeDirection {
  name: string;
  content: string;
  signals: string[];
}

interface RoleDocument {
  definition: typeof roleDefinitions[number];
  version: string;
  hash: string;
  sources: string;
  directions: KnowledgeDirection[];
  rules: KnowledgeRule[];
}

export interface ResumeKnowledgeSelection {
  status: 'matched' | 'ambiguous' | 'unmatched' | 'missing-jd';
  revision: string;
  roles: Array<{
    id: string;
    documentId: string;
    sourceFile: string;
    version: string;
    hash: string;
    directions: string[];
    ruleIds: string[];
  }>;
  instruction: string;
  ruleCards?: { id: string; title: string; content: string }[];
  jobScopes?: Array<{ quote: string; ruleIds: readonly string[] }>;
}

interface DirectionRubric {
  role: string;
  label: string;
  dimensions: Array<{ evidence: string; weight: number; ruleIds: string[]; fullEvidence?: string[] }>;
}

export class LocalResumeKnowledge {
  private constructor(private readonly documents: RoleDocument[], private readonly star: string,
    private readonly directions: Map<string, DirectionRubric>, readonly revision: string) {}

  static async load(options: ResumeKnowledgeOptions): Promise<LocalResumeKnowledge> {
    const [documents, skill, method, rubrics] = await Promise.all([
      Promise.all(roleDefinitions.map(async definition => parseRoleDocument(definition, await readKnowledgeFile(join(options.directory, definition.fileName))))),
      readKnowledgeFile(options.skillPath),
      readKnowledgeFile(join(dirname(options.skillPath), 'references', 'star-method.md')),
      readKnowledgeFile(join(options.directory, 'direction-rubrics.json')),
    ]);
    const star = ['事实底稿与 JD 映射', '用 STAR 检查每段经历', '形成具体优化点并改写', '交付前核对']
      .map(title => {
        const section = markdownSections(skill).get(title);
        if (!section) throw new Error(`Resume STAR Skill is missing section ${title}`);
        return `## ${title}\n${section}`;
      }).join('\n\n').replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1');
    const methodSections = markdownSections(method);
    const practicalMethod = ['如何在简历中使用', '信息缺失时的检查'].map(title => {
      const section = methodSections.get(title);
      if (!section) throw new Error(`Resume STAR reference is missing section ${title}`);
      return `## ${title}\n${section}`;
    }).join('\n\n');
    const revision = hash(['jd-wiki-v1', ...documents.map(document => document.hash), hash(skill), hash(method), hash(rubrics)].join('\n'));
    return new LocalResumeKnowledge(documents, `${star}\n\n${practicalMethod}`, parseDirectionRubrics(rubrics, documents), revision);
  }

  select(jobDescription: string | null, requestedQuotes?: string[]): ResumeKnowledgeSelection {
    const original = jobDescription ?? '';
    const jd = normalize(original);
    const aiRelevant = /\b(?:ai|rag|agent|llm)\b|大模型|人工智能|模型/iu.test(jd);
    const title = findRoleTitle(jd);
    const titled = this.documents.filter(document => document.definition.title.test(title));
    const ranked = this.documents.map(document => ({ document,
      // 通用词在多个方向出现只能计一次；职责动作比“流程、分析”等泛词更有区分度。
      score: roleTaskScore(document.definition.id, jd) + new Set(document.directions
        .filter(direction => aiRelevant || !/\bai\b/iu.test(direction.name)).flatMap(direction => direction.signals)
        .filter(signal => jd.includes(signal) && !['流程', '分析', 'api', 'agent', 'sql'].includes(signal))).size,
    })).sort((left, right) => right.score - left.score);
    const candidates = titled.length ? titled : ranked.filter(item => item.score >= 2 && item.score === ranked[0]?.score).map(item => item.document);
    const status = !jd.trim() ? 'missing-jd' : candidates.length > 1 ? 'ambiguous' : candidates.length ? 'matched' : 'unmatched';
    const clauses = jdQuotes(original);
    const families = candidates.map(document => document.definition.id);
    const jobScopes = [...new Set(requestedQuotes ?? clauses)].filter(quote => quote.trim() && original.includes(quote))
      .map(quote => {
        const fragments = jdQuotes(quote);
        const bounds = clauses.filter(clause => fragments.some(fragment => clause.includes(fragment)));
        return { quote, ruleIds: jdWikiRuleIds(families, quote, bounds) };
      });
    const selectedIds = new Set(jobScopes.flatMap(scope => scope.ruleIds));
    const roles: ResumeKnowledgeSelection['roles'] = [];
    const contexts: string[] = [];
    const ruleCards: NonNullable<ResumeKnowledgeSelection['ruleCards']> = [];
    for (const document of candidates) {
      const applicableDirections = document.directions.filter(direction => aiRelevant || !/\bai\b/iu.test(direction.name));
      const directions = applicableDirections.map(direction => ({ direction,
        score: direction.signals.filter(signal => jd.includes(signal)).length,
      })).filter(item => item.score > 0).sort((left, right) => right.score - left.score).slice(0, 2).map(item => item.direction);
      const selected = document.rules.filter(rule => selectedIds.has(rule.id));
      roles.push({ id: document.definition.id, documentId: `ROLE-${document.definition.prefix}`, sourceFile: document.definition.fileName,
        version: document.version, hash: document.hash, directions: directions.map(direction => direction.name), ruleIds: selected.map(rule => rule.id) });
      ruleCards.push(...selected.map(({ id, title, content }) => ({ id, title, content })));
      contexts.push([
        `## ${document.definition.label}岗位参考 · ROLE-${document.definition.prefix} · ${document.version}`,
        ...selected.map(rule => `### ${rule.id} ${rule.title}\n${rule.content}`),
        `### 职业资料来源\n${document.sources}`,
      ].join('\n\n'));
    }
    const selectionInstruction = status === 'matched' ? '已按明确 JD 选择岗位参考，逐条检查触发条件后再应用。'
      : status === 'ambiguous' ? 'JD 同时对应多个岗位族，结合交付任务区分适用规则，并在事实缺口中提示确认主投方向。'
        : status === 'missing-jd' ? '未找到明确的 JD 字段或标记段落。仅按已知事实作通用检查，并提示补充目标岗位要求。'
          : 'JD 与现有三类岗位知识没有明确对应。按 STAR 和已有事实作通用检查，岗位专属结论需要补充适用规则。';
    return {
      status, revision: this.revision, roles, ruleCards, jobScopes,
      instruction: [
        '# 本地岗位知识与 STAR 编辑方法',
        '这些是编辑参考。候选人事实证据取自输入简历及用户确认材料。规则编号可用于解释建议依据，输出严格遵循执行契约。',
        '参考资料中的合成案例没有作为候选人事实加载。岗位选择只使用明确的 JD 数据。',
        '岗位规则只用于绑定的招聘原句。没有匹配规则的要求按 JD 原文核对。相邻业务对象的经历仅用于说明可迁移性，不能证明该招聘要求已经满足。',
        selectionInstruction, this.star, ...contexts,
      ].join('\n\n'),
    };
  }

  instructionFor(messages: readonly AiSceneMessage[]): string {
    const selection = this.select(extractResumeJobDescription(messages));
    return selection.instruction + '\n\n招聘原句及允许使用的规则：\n'
      + JSON.stringify(selection.jobScopes?.filter(scope => scope.ruleIds.length) ?? []);
  }

  forDirection(role: string, id: string) {
    const document = this.documents.find(item => item.definition.id === role);
    const rubric = this.directions.get(id);
    if (!document || rubric?.role !== role) return undefined;
    const dimensions = rubric.dimensions.map(({ evidence, weight, ruleIds, fullEvidence }, index) => ({
      id: 'dimension-' + (index + 1), evidence, weight, ruleIds: [...ruleIds], ...(fullEvidence && { fullEvidence: [...fullEvidence] }),
    }));
    const selectedIds = new Set(dimensions.flatMap(dimension => dimension.ruleIds));
    return {
      revision: this.revision,
      guidance: dimensions.map(dimension => `${rubric.label} · ${dimension.evidence}`),
      dimensions,
      ruleCards: document.rules.filter(rule => selectedIds.has(rule.id)).map(({ id, title, content }) => ({ id, title, content })),
    };
  }
}

function findRoleTitle(jd: string): string {
  for (const raw of jd.split('\n')) {
    const line = raw.trim().replace(/^(?:岗位名称|职位名称|招聘岗位|目标岗位|职位|岗位)\s*[:：]\s*/u, '');
    const clause = line.split(/[，,。；;(（]|\s[-—–]\s/u)[0]!;
    // 简短职位名称可位于招聘平台页眉之后；职责长句中的协作对象不作为职位。
    if (clause.length <= 60 && /(?:实习生|工程师|开发者|产品经理|产品助理|产品运营|运营专员|产品岗|\b(?:intern|engineer|developer|manager|operations)\b)/iu.test(clause)
      && !/^(?:\d+[.、)]\s*)?(?:参与|负责|协助|与|和|你将|能够|熟悉|具备)/u.test(clause)) return clause;
  }
  const firstLine = jd.split('\n').find(line => line.trim()) ?? '';
  return firstLine.split(/[，,。；;(（]|\s[-—–]\s/u)[0]!;
}

function roleTaskScore(role: typeof roleDefinitions[number]['id'], jd: string): number {
  const patterns = {
    development: [/(?:开发|研发|编码|实现|调试)/u, /(?:接口|代码|编程|数据结构|前端|后端)/u,
      /(?:agent|rag|模型|工具调用|tool).{0,24}(?:开发|研发|搭建|调试|编排)|(?:开发|研发|调试).{0,24}(?:agent|rag|接口|工具)/iu],
    operations: [/(?:社群|用户运营|内容运营|活动运营|拉新|留存|转化率)/u, /(?:触达|投放|招募|增长运营|账号运营)/u],
    product: [/(?:用户访谈|用户研究|需求调研|原型设计|prd|需求文档)/iu, /(?:产品规划|需求优先级|产品路线|产品验收|竞品分析)/u],
  };
  return patterns[role].filter(pattern => pattern.test(jd)).length * 4;
}

export function extractResumeJobDescription(messages: readonly AiSceneMessage[]): string | null {
  for (const message of [...messages].reverse()) {
    if (message.role !== 'user') continue;
    const content = message.content.trim();
    try {
      const parsed: unknown = JSON.parse(content);
      if (parsed && typeof parsed === 'object' && 'jobDescription' in parsed && typeof parsed.jobDescription === 'string') {
        return parsed.jobDescription;
      }
    } catch { /* Text inputs can identify the JD with an explicit section label. */ }
    const labelled = /(?:^|\n)[\t ]*(?:#{1,6}\s*)?(?:\*\*)?(?:岗位要求|目标岗位(?:要求)?|招聘信息|JD|Job Description)(?:\*\*)?[\t ]*(?:[：:][\t ]*|\r?\n)([\s\S]*)/iu.exec(content);
    if (labelled) {
      return labelled[1]!.split(/\n[\t ]*(?:#{1,6}\s*)?(?:\*\*)?(?:原始简历|简历(?:正文|内容)?|Resume|Candidate Facts)(?:\*\*)?[\t ]*(?:[：:]|\r?\n)/iu)[0]!.trim();
    }
  }
  return null;
}

async function readKnowledgeFile(path: string): Promise<string> {
  const buffer = await readFile(path);
  if (!buffer.length || buffer.length > 128 * 1024) throw new Error('Resume knowledge file must contain 1 to 131072 bytes');
  return buffer.toString('utf8').replace(/^\uFEFF/u, '').replace(/\r\n/gu, '\n');
}

function markdownSections(content: string): Map<string, string> {
  return new Map(content.split(/^## /mu).slice(1).map(section => {
    const newline = section.indexOf('\n');
    return [section.slice(0, newline).trim(), section.slice(newline + 1).trim()];
  }));
}

function parseRoleDocument(definition: typeof roleDefinitions[number], content: string): RoleDocument {
  const sections = markdownSections(content);
  const section = (number: number): string => {
    const match = [...sections].find(([title]) => title.startsWith(`${number}. `));
    if (!match) throw new Error(`${definition.fileName} is missing section ${number}`);
    return match[1];
  };
  if (!content.includes(`| 文档编号 | ROLE-${definition.prefix} |`)) throw new Error(`${definition.fileName} has an invalid role identifier`);
  const version = /^\| 版本与日期 \| ([^|]+) \|$/mu.exec(content)?.[1]?.trim();
  if (!version) throw new Error(`${definition.fileName} is missing its version`);
  const directions = section(2).split('\n').filter(line => line.startsWith('| ')).slice(2).map(line => {
    const cells = line.split('|').slice(1, -1).map(cell => cell.trim());
    const signals = [cells[0]!, ...cells.slice(1).flatMap(cell => cell.split('、'))];
    return { name: cells[0]!, content: line, signals: [...new Set(signals.map(normalize))] };
  });
  const rules = section(4).split(/^### /mu).slice(1).map(block => {
    const heading = new RegExp(`^(${definition.prefix}-\\d{2}) ([^\\n]+)\\n`).exec(block);
    if (!heading) throw new Error(`${definition.fileName} contains an invalid rule heading`);
    const body = block.slice(heading[0].length).trim();
    for (const field of ['适用', '触发信号', '优化动作', '事实依据', '追问', '完成判断']) {
      if (!body.includes(`**${field}**`)) throw new Error(`${heading[1]} is missing ${field}`);
    }
    return { id: heading[1]!, title: heading[2]!, content: body };
  });
  if (directions.length === 0 || rules.length !== 10 || new Set(rules.map(rule => rule.id)).size !== 10
    || !rules.every((rule, index) => rule.id === `${definition.prefix}-${String(index + 1).padStart(2, '0')}`)) {
    throw new Error(`${definition.fileName} must define directions and ten ordered rules`);
  }
  return { definition, version, hash: hash(content), sources: section(10), directions, rules };
}

function parseDirectionRubrics(content: string, documents: RoleDocument[]): Map<string, DirectionRubric> {
  const { version, directions } = JSON.parse(content) as { version?: string; directions?: Record<string, DirectionRubric> };
  if (!version || !directions || Array.isArray(directions)) throw new Error('Missing resume direction Wiki catalog');
  const catalog = new Map(Object.entries(directions));
  for (const [id, rubric] of catalog) {
    const role = documents.find(document => document.definition.id === rubric?.role);
    if (!role || !rubric.label?.trim() || rubric.dimensions?.length !== 4
      || rubric.dimensions.some(dimension => !dimension.evidence?.trim() || !Number.isInteger(dimension.weight) || dimension.weight <= 0
        || !Array.isArray(dimension.ruleIds) || dimension.ruleIds.length < 1 || dimension.ruleIds.length > 2
        || dimension.ruleIds.some(ruleId => !role.rules.some(rule => rule.id === ruleId))
        || dimension.fullEvidence !== undefined && (!Array.isArray(dimension.fullEvidence) || dimension.fullEvidence.length < 2
          || dimension.fullEvidence.length > 5 || dimension.fullEvidence.some(part => typeof part !== 'string' || !part.trim() || part.length > 200)))
      || rubric.dimensions.reduce((sum, dimension) => sum + dimension.weight, 0) !== 100) {
      throw new Error(`Invalid resume direction Wiki rubric: ${id}`);
    }
  }
  return catalog;
}

function normalize(text: string): string { return text.normalize('NFKC').toLowerCase(); }
function hash(text: string): string { return createHash('sha256').update(text, 'utf8').digest('hex'); }
