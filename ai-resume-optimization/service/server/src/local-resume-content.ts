import type { AiResumeDocument, AiResumeSuggestion } from '@xiaochengzi/contracts/ai-scenes';

interface EditingUnit {
  unitId: string;
  targetBlockId: string;
  sectionTitle: string;
  blockTitle: string | null;
  label: string;
  text: string;
  requiredFacts: string[];
  start: number;
  end: number;
  lineStart: number;
  lineEnd: number;
}

const RESPONSIBILITY = ['独立', '参与', '协助', '主导', '负责'];
const responsibilityEquivalents = [/(?:独立|独自)/u, /(?:参与|作为(?:团队|项目)成员)/u, /协助/u, /(?:主导|牵头)/u, /负责/u];
const technicalEquivalents: Record<string, string[]> = { api: ['接口'], ui: ['界面'], llm: ['大语言模型', '大模型'], case: ['用例'] };

function comparable(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '');
}

function quantities(value: string): string[] {
  return [...value.normalize('NFKC').matchAll(/\d+(?:\.\d+)?(?:\s*[%+])?/gu)].map(match => match[0].replace(/\s/gu, ''));
}

function technicalTerms(value: string): string[] {
  return [...value.matchAll(/[A-Za-z][A-Za-z0-9]*(?:(?:[.-][A-Za-z0-9]+)|[+#]+)*/gu)].map(match => match[0]);
}

function editingUnits(document: AiResumeDocument): EditingUnit[] {
  const units: EditingUnit[] = [];
  for (const section of document.sections) {
    for (const block of section.blocks) {
      if (!block.body) continue;
      let fenced = false;
      let ordinal = 0;
      for (const match of block.body.matchAll(/[^\r\n]+/gu)) {
        const line = match[0];
        if (/^\s*(?:```|~~~)/u.test(line)) { fenced = !fenced; continue; }
        // 结构行留在原文中，模型不能通过改写正文破坏标题、表格或代码块。
        if (fenced || !line.trim() || /^\s*(?:#{1,6}\s|\|.*\|\s*$|(?:[-*_]\s*){3,}$)/u.test(line)) continue;
        const marker = line.match(/^\s*(?:(?:[-*+]|\d+[.)])\s+)?/u)![0];
        const rest = line.slice(marker.length);
        const label = rest.match(/^(?:\*\*[^*\r\n]+?\*\*\s*[：:]|\*\*[^*\r\n]+?[：:]\*\*|[^:：。\r\n]{1,32}[：:])\s*/u)?.[0] ?? '';
        const text = rest.slice(label.length).trimEnd();
        if (!text) continue;
        const start = match.index + marker.length + label.length;
        units.push({ unitId: `${block.blockId}:unit-${ordinal++}`, targetBlockId: block.blockId,
          sectionTitle: section.title, blockTitle: block.title, label, text,
          requiredFacts: [...new Set([...technicalTerms(text), ...quantities(text), ...RESPONSIBILITY.filter(word => text.includes(word))])],
          start, end: start + text.length, lineStart: match.index, lineEnd: match.index + line.length + (block.body.slice(match.index + line.length).match(/^\r?\n/u)?.[0].length ?? 0) });
      }
    }
  }
  return units;
}

export function resumeEditingUnits(document: AiResumeDocument) {
  return editingUnits(document).map(unit => ({ unitId: unit.unitId, targetBlockId: unit.targetBlockId,
    sectionTitle: unit.sectionTitle, blockTitle: unit.blockTitle, label: unit.label, text: unit.text, requiredFacts: unit.requiredFacts }));
}

function fidelityIssue(before: string, after: string, citedFacts: string[]): string | null {
  if (!after.trim() || after.length > 20_000 || /[\r\n]/u.test(after)) return 'INVALID_UNIT_TEXT';
  if (/^\s*(?:[-*+]\s|#{1,6}\s|\|)/u.test(after)) return 'STRUCTURE_IN_UNIT';
  const normalized = comparable(after);
  if (technicalTerms(before).some(term => !normalized.includes(comparable(term))
    && !technicalEquivalents[term.toLowerCase()]?.some(alias => normalized.includes(comparable(alias))))) return 'TECHNICAL_FACT_REMOVED';
  if (/\bPRD\b|产品需求文档/iu.test(after) && !/\bPRD\b|产品需求文档/iu.test(before)) return 'UNSOURCED_PRODUCT_DOCUMENT';
  const beforeNumbers = new Set(quantities(before));
  const afterNumbers = new Set(quantities(after));
  const citedNumbers = new Set(citedFacts.flatMap(quantities));
  if ([...beforeNumbers].some(number => !afterNumbers.has(number))
    || [...afterNumbers].some(number => !beforeNumbers.has(number) && !citedNumbers.has(number))) return 'QUANTITY_CHANGED';
  for (const responsibility of responsibilityEquivalents) {
    if (responsibility.test(before) !== responsibility.test(after)) return 'RESPONSIBILITY_CHANGED';
  }
  // 新增括号说明必须能在源句中找到依据，避免把补充提示、占位符当作投递正文。
  for (const match of after.matchAll(/[（([【{]([^）)\]】}\r\n]+)[）)\]】}]/gu)) {
    if (!comparable(before).includes(comparable(match[1]!))) return 'UNSOURCED_ANNOTATION';
  }
  if (/[?？]/u.test(after) && !/[?？]/u.test(before)) return 'QUESTION_IN_RESUME';
  const instructions = /(?:请|待|需(?:要)?)(?:补充|填写|确认|核实)|\b(?:TODO|TBD)\b/giu;
  if ([...after.matchAll(instructions)].some(match => !before.includes(match[0]))) return 'PLACEHOLDER_IN_RESUME';
  return null;
}

export function assembleResumeUnitEdits(document: AiResumeDocument, edits: unknown[], sourceReferences: ReadonlyMap<string, string[]> = new Map(), removals: ReadonlySet<string> = new Set()) {
  const units = new Map(editingUnits(document).map(unit => [unit.unitId, unit]));
  const occurrences = new Map<string, number>();
  for (const edit of edits) {
    if (edit && typeof edit === 'object' && 'unitId' in edit && typeof edit.unitId === 'string') {
      occurrences.set(edit.unitId, (occurrences.get(edit.unitId) ?? 0) + 1);
    }
  }
  const accepted = new Map<string, Array<{ unit: EditingUnit; afterText: string; rationale: string }>>();
  const rejected: string[] = [];
  const rejectedUnits: Array<{ unitId: string; reason: string }> = [];
  for (const edit of edits) {
    if (!edit || typeof edit !== 'object' || Array.isArray(edit)) { rejected.push('INVALID_EDIT'); continue; }
    const value = edit as Record<string, unknown>;
    const unit = typeof value.unitId === 'string' ? units.get(value.unitId) : undefined;
    if (Object.keys(value).length !== 3 || !['unitId', 'afterText', 'rationale'].every(key => Object.hasOwn(value, key))
      || !unit || typeof value.afterText !== 'string' || typeof value.rationale !== 'string'
      || !value.rationale.trim() || value.rationale.length > 4000 || occurrences.get(unit.unitId) !== 1) {
      rejected.push('INVALID_EDIT'); continue;
    }
    const references = sourceReferences.get(unit.unitId) ?? [];
    if (references.some(id => units.get(id)?.targetBlockId !== unit.targetBlockId)) {
      rejected.push('INVALID_FACT_SOURCE'); rejectedUnits.push({ unitId: unit.unitId, reason: 'INVALID_FACT_SOURCE' }); continue;
    }
    const removing = value.afterText === '' && removals.has(unit.unitId);
    const issue = removing ? null : fidelityIssue(unit.text, value.afterText, references.map(id => units.get(id)!.text));
    if (issue) { rejected.push(issue); rejectedUnits.push({ unitId: unit.unitId, reason: issue }); continue; }
    if (unit.label && comparable(value.afterText).startsWith(comparable(unit.label))) {
      rejected.push('REPEATED_LABEL'); rejectedUnits.push({ unitId: unit.unitId, reason: 'REPEATED_LABEL' }); continue;
    }
    if (value.afterText === unit.text) continue;
    const group = accepted.get(unit.targetBlockId) ?? [];
    group.push({ unit, afterText: value.afterText, rationale: value.rationale });
    accepted.set(unit.targetBlockId, group);
  }
  const suggestions: AiResumeSuggestion[] = [];
  for (const section of document.sections) {
    for (const block of section.blocks) {
      const group = accepted.get(block.blockId);
      if (!group?.length || !block.body) continue;
      let afterText = block.body;
      for (const edit of [...group].sort((left, right) => right.unit.start - left.unit.start)) {
        const { unit } = edit;
        afterText = edit.afterText
          ? afterText.slice(0, unit.start) + edit.afterText + afterText.slice(unit.end)
          : afterText.slice(0, unit.lineStart) + afterText.slice(unit.lineEnd);
      }
      if (group.some(edit => edit.afterText === '')) afterText = afterText.trimEnd();
      suggestions.push({ suggestionId: `suggestion-${suggestions.length + 1}`, category: 'CONTENT_EXPRESSION',
        targetBlockId: block.blockId, targetField: 'BODY', beforeText: block.body, afterText,
        rationale: [...new Set(group.map(edit => edit.rationale))].join('\n').slice(0, 4000), factGap: false });
    }
  }
  return { suggestions, rejected, rejectedUnits,
    appliedUnitIds: [...accepted.values()].flatMap(group => group.map(edit => edit.unit.unitId)) };
}
