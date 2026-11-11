import { useMemo } from 'react'
import { Alert, Tabs } from 'antd'
import { createResumeSnapshot, targetKey } from '@resume/api/resume-ai-document'
import type { ResumeChange } from '@resume/api/resume-optimization'
import type { CompletedOptimization } from '@resume/store/optimizationStore'
import { comparisonHighlightPlugin, resumeComparisonMarks } from '@resume/lib/resume-comparison'
import PreviewPanel from '@resume/components/PreviewPanel'
import MarkdownContent from '@resume/components/templates/shared/MarkdownContent'
import styles from '@resume/pages/OptimizePage.module.less'

function ChangeComparison({ change }: { change: ResumeChange }) {
  const highlights = useMemo(() => {
    const marks = resumeComparisonMarks(change.before, change.after)
    return { before: [comparisonHighlightPlugin(marks.before)], after: [comparisonHighlightPlugin(marks.after)] }
  }, [change.before, change.after])
  return <div className={styles.comparison}>
    <section className={styles.diffContent} aria-label="优化前"><h4>优化前</h4>
      {change.before ? <MarkdownContent content={change.before} plugins={highlights.before} /> : <p>未填写内容</p>}
    </section>
    <section className={styles.diffContent} aria-label="优化后"><h4>优化后</h4>
      <MarkdownContent content={change.after} plugins={highlights.after} />
    </section>
  </div>
}

export default function OptimizationReview({ completed }: { completed: CompletedOptimization }) {
  const { result, optimized } = completed
  const summary = result.reviewSummary
  const snapshot = createResumeSnapshot(optimized)
  const labels = new Map<string, string>()
  for (const section of snapshot.document.sections) for (const block of section.blocks) {
    const target = snapshot.targets.get(block.blockId)
    if (target) labels.set(targetKey(target), [section.title, block.title].filter(Boolean).join(' · '))
  }
  return <div className={styles.review} data-testid="optimization-result">
    <p className={styles.resultSummary} role="status">
      <strong>{summary?.substantiveUnits !== undefined ? `已检查 ${summary.reviewedUnits} 段，实质优化 ${summary.substantiveUnits} 段，措辞调整 ${summary.minorUnits} 段`
        : summary ? `已检查 ${summary.reviewedUnits} 段，修改 ${summary.changedUnits} 段`
        : result.changes.length ? `已更新 ${result.changes.length} 个模块` : '本次没有可直接应用的修改'}</strong>
      <span>{summary ? `保留 ${summary.retainedUnits} 段，确认后返回编辑器调整样式。` : '核对内容，确认后继续编辑和导出。'}</span>
    </p>
    {!!summary?.protectedUnits && <Alert type="warning" showIcon
      title={`有 ${summary.protectedUnits} 段未通过优化验收，已保留原文。${summary.unmetUnits ? `其中 ${summary.unmetUnits} 段未完成固定编辑目标。` : ''}可在建议补充信息中查看原因。`} />}
    <Tabs defaultActiveKey="resume" items={[
      { key: 'resume', label: '优化后简历', children: <div className={styles.resultPreview}><PreviewPanel resume={optimized} printing /></div> },
      { key: 'original', label: '原简历', children: <div className={styles.resultPreview}><PreviewPanel resume={completed.original} printing /></div> },
      { key: 'changes', label: `修改对比（${result.changes.length}）`, disabled: !result.changes.length, children: <>
        <div className={styles.diffLegend} aria-label="对比颜色说明"><span><i className={styles.modifiedSwatch} />原文修改</span><span><i className={styles.addedSwatch} />新增段落</span></div>
        <div data-testid="optimization-comparison">{result.changes.map(change => <article className={styles.change} key={targetKey(change)}>
          <h3>{labels.get(targetKey(change))}</h3><ChangeComparison change={change} />
          {change.reason && <p className={styles.reason}>修改说明　{change.reason}</p>}
        </article>)}</div>
      </> },
    ]} />
    {result.questions.length > 0 && <details className={styles.questions} open={!result.changes.length}>
      <summary>建议补充信息（{result.questions.length}）</summary>
      <p>可按真实经历补充，也可继续编辑和导出。</p>
      <ul>{result.questions.map((question, index) => <li key={index}>{question}</li>)}</ul>
    </details>}
  </div>
}
