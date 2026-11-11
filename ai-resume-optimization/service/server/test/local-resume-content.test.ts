import { describe, expect, it } from 'vitest';
import type { AiResumeDocument } from '@xiaochengzi/contracts/ai-scenes';
import { assembleResumeUnitEdits, resumeEditingUnits } from '../src/local-resume-content.js';

function document(body: string): AiResumeDocument {
  return { schemaVersion: 'resume-document-v1', identity: { fullName: '合成候选人', headline: null, contacts: [] }, sections: [{
    sectionId: 'projects', sectionType: 'PROJECT', title: '项目经历', blocks: [{ blockId: 'project-1', blockType: 'PROJECT',
      title: '合成知识问答项目', subtitle: '独立开发者', dateRange: null, location: null, body, bullets: [] }],
  }] };
}

const sourceLines = [
  '- **项目定位**：构建支持 Markdown / PDF / TXT 导入的知识问答 Agent。',
  '- **知识处理**：完成文档解析、文本分块、Metadata 标记和向量检索。',
  '- **Agent 能力**：设计知识查询、文档总结等 4 类 Skill。',
  '- **RAG 优化**：针对无关召回干扰，引入 Query Rewrite、Top-K 检索与过滤，通过 JSON 输出统一字段，减少解析异常。',
  '- **工程实现**：使用 TypeScript / Node.js 开发 HTTP API，前端实现文档管理与引用展示。',
  '- **项目交付**：独立完成 Demo、README、API 文档和测试 Case。',
];

describe('source-owned resume editing units', () => {
  it('rewrites one item while preserving the other five items and all Markdown labels byte-for-byte', () => {
    const body = sourceLines.join('\n');
    const source = document(body);
    const units = resumeEditingUnits(source);
    expect(units).toHaveLength(6);
    const target = units.find(unit => unit.label.includes('RAG'))!;
    const afterText = '针对无关召回干扰，采用 Query Rewrite、Top-K 检索与过滤，并以 JSON 统一输出字段，减少解析异常。';
    const result = assembleResumeUnitEdits(source, [{ unitId: target.unitId, afterText, rationale: '突出问题、方法和已有结果。' }]);
    expect(result.rejected).toEqual([]);
    expect(result.suggestions).toHaveLength(1);
    expect(result.suggestions[0]!.beforeText).toBe(body);
    expect(result.suggestions[0]!.afterText).toBe(body.replace(target.text, afterText));
    expect(result.suggestions[0]!.afterText.split('\n')).toHaveLength(6);
    for (const line of sourceLines.filter(line => !line.includes('RAG'))) expect(result.suggestions[0]!.afterText).toContain(line);
    expect(source.sections[0]!.blocks[0]!.body).toBe(body);
  });

  it('merges multiple edits with original offsets and preserves CRLF, blank lines, list markers and headings', () => {
    const body = '# 实施与交付\r\n\r\n  - **开发**：实现查询流程。  \r\n  - **交付**：完成测试记录。\r\n';
    const source = document(body);
    const units = resumeEditingUnits(source);
    const result = assembleResumeUnitEdits(source, [
      { unitId: units[0]!.unitId, afterText: '围绕查询需求实现处理流程。', rationale: '说明目标。' },
      { unitId: units[1]!.unitId, afterText: '整理测试记录。', rationale: '简化表达。' },
    ]);
    expect(result.suggestions[0]!.afterText).toBe('# 实施与交付\r\n\r\n  - **开发**：围绕查询需求实现处理流程。  \r\n  - **交付**：整理测试记录。\r\n');
  });

  it('keeps four independent strengths when only one strength is rewritten', () => {
    const lines = ['- 熟悉 Claude Code、Codex 和 Cursor，验证与修正生成代码。', '- 具备 Agent 与 RAG 实践。',
      '- 可独立完成前端原型与接口联调。', '- 能整理文档与测试记录。'];
    const source = document(lines.join('\n'));
    const unit = resumeEditingUnits(source)[0]!;
    const result = assembleResumeUnitEdits(source, [{ unitId: unit.unitId,
      afterText: '使用 Claude Code、Codex 和 Cursor 辅助开发，并验证与修正生成代码。', rationale: '明确验证责任。' }]);
    expect(result.suggestions[0]!.afterText.split('\n')).toHaveLength(4);
    for (const line of lines.slice(1)) expect(result.suggestions[0]!.afterText).toContain(line);
  });

  it.each([
    ['TECHNICAL_FACT_REMOVED', '使用 TypeScript 和 Node.js 开发 HTTP API。', '完成服务端开发。'],
    ['QUANTITY_CHANGED', '参与交付 3 条流程、6 个 Tool、4 类 Skill 和 40+ 条 Case。', '参与交付 3 条流程、6 个 Tool、4 类 Skill 和 30+ 条 Case。'],
    ['QUANTITY_CHANGED', '完成测试并记录结果。', '完成测试，准确率提升 30%。'],
    ['RESPONSIBILITY_CHANGED', '参与完成流程开发。', '主导完成流程开发。'],
    ['RESPONSIBILITY_CHANGED', '可独立完成接口联调。', '可完成接口联调。'],
    ['UNSOURCED_ANNOTATION', '筛选和裁剪历史信息，降低无关上下文干扰。', '筛选和裁剪历史信息（具体裁剪策略）。'],
    ['UNSOURCED_ANNOTATION', '建立测试集并分析失败样例。', '建立测试集并分析失败样例（补充：测试集规模和改进结果）。'],
    ['PLACEHOLDER_IN_RESUME', '建立测试集并分析失败样例。', '建立测试集，请补充实际测试结果。'],
    ['QUESTION_IN_RESUME', '完成流程验证。', '完成流程验证，结果如何？'],
    ['INVALID_UNIT_TEXT', '完成流程验证。', '完成流程验证。\n新增一条经历。'],
    ['STRUCTURE_IN_UNIT', '完成流程验证。', '- 完成流程验证。'],
  ])('preserves the original item when the edit has %s', (reason, before, afterText) => {
    const source = document(`- ${before}`);
    const unit = resumeEditingUnits(source)[0]!;
    const result = assembleResumeUnitEdits(source, [{ unitId: unit.unitId, afterText, rationale: '合成边界测试。' }]);
    expect(result.suggestions).toEqual([]);
    expect(result.rejected).toEqual([reason]);
    expect(source.sections[0]!.blocks[0]!.body).toBe(`- ${before}`);
  });

  it('retains numbers and technical terms across harmless spacing changes', () => {
    const source = document('参与交付 3 条 Agent 流程、6 个 Tool、4 类 Skill 和 40+ 条测试 Case。');
    const unit = resumeEditingUnits(source)[0]!;
    const result = assembleResumeUnitEdits(source, [{ unitId: unit.unitId,
      afterText: '参与完成 3条 Agent 流程、6个 Tool、4类 Skill 与 40+条测试 Case 的交付。', rationale: '明确交付。' }]);
    expect(result.rejected).toEqual([]);
    expect(result.suggestions).toHaveLength(1);
  });

  it('accepts equivalent participation and interface wording without upgrading responsibility', () => {
    const source = document('参与使用 Node.js 完成 API 开发。');
    const unit = resumeEditingUnits(source)[0]!;
    const result = assembleResumeUnitEdits(source, [{ unitId: unit.unitId,
      afterText: '作为团队成员，使用 Node.js 完成接口开发。', rationale: '明确原有参与方式，术语保持等义。' }]);
    expect(result.rejected).toEqual([]);
    expect(result.suggestions[0]!.afterText).toContain('作为团队成员');
    expect(assembleResumeUnitEdits(source, [{ unitId: unit.unitId,
      afterText: '负责使用 Node.js 完成接口开发。', rationale: '合成职责升级。' }]).rejected).toContain('RESPONSIBILITY_CHANGED');
  });

  it('uses an existing metric only through cited facts in the same experience block', () => {
    const source = document('测试集包含 50 条业务 Case。\n使用测试集评估流程质量。');
    const [fact, unit] = resumeEditingUnits(source);
    const edit = { unitId: unit!.unitId, afterText: '基于 50 条业务 Case 评估流程质量。', rationale: '引用本项目已有的测试规模。' };
    expect(assembleResumeUnitEdits(source, [edit]).rejected).toContain('QUANTITY_CHANGED');
    const references = new Map([[unit!.unitId, [unit!.unitId, fact!.unitId]]]);
    expect(assembleResumeUnitEdits(source, [edit], references).rejected).toEqual([]);
    expect(assembleResumeUnitEdits(source, [{ ...edit, afterText: '评估流程质量，成功率达到 50%。' }], references).rejected).toContain('QUANTITY_CHANGED');
    expect(assembleResumeUnitEdits(source, [edit], new Map([[unit!.unitId, ['other-project:unit-0']]])).rejected).toContain('INVALID_FACT_SOURCE');
  });

  it('preserves tables and fenced examples without exposing them as editable prose', () => {
    const source = document('# 技能\n\n| Agent | Tool |\n| --- | --- |\n| 流程编排 | API |\n\n```json\n{"example":true}\n```\n\n完成资料整理。');
    const units = resumeEditingUnits(source);
    expect(units.map(unit => unit.text)).toEqual(['完成资料整理。']);
    const result = assembleResumeUnitEdits(source, [{ unitId: units[0]!.unitId, afterText: '整理业务资料。', rationale: '明确对象。' }]);
    expect(result.suggestions[0]!.afterText).toContain('| Agent | Tool |\n| --- | --- |\n| 流程编排 | API |');
    expect(result.suggestions[0]!.afterText).toContain('```json\n{"example":true}\n```');
  });

  it('rejects ambiguous IDs, repeated labels and old whole-block edit scopes', () => {
    const source = document(sourceLines.join('\n'));
    const unit = resumeEditingUnits(source)[0]!;
    const duplicate = { unitId: unit.unitId, afterText: unit.text + ' ', rationale: '重复修改。' };
    expect(assembleResumeUnitEdits(source, [duplicate, duplicate]).suggestions).toEqual([]);
    expect(assembleResumeUnitEdits(source, [{ ...duplicate, unitId: unit.targetBlockId }]).suggestions).toEqual([]);
    expect(assembleResumeUnitEdits(source, [{ ...duplicate, afterText: unit.label + unit.text }]).rejected).toEqual(['REPEATED_LABEL']);
  });
});
