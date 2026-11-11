import { useState } from 'react'
import { Alert, Button, Empty, Segmented, Spin } from 'antd'
import { CheckCircle2, CircleHelp, CircleX, MinusCircle } from 'lucide-react'
import type { MatchAssessment, MatchStatus, RequirementMatch } from '@resume/api/resume-match'
import type { ResumeData } from '@resume/types/resume'
import { createResumeSnapshot } from '@resume/api/resume-ai-document'
import styles from '@resume/pages/OptimizePage.module.less'

const statuses = {
  MATCHED: { label: '已体现', className: styles.matched, Icon: CheckCircle2 },
  PARTIAL: { label: '体现不足', className: styles.partial, Icon: CircleHelp },
  NOT_SHOWN: { label: '未体现', className: styles.partial, Icon: MinusCircle },
  MISMATCH: { label: '明确不符', className: styles.mismatch, Icon: CircleX },
}
const categories = { HARD: '硬性要求', SKILL: '专业技能', EXPERIENCE: '经历要求', SOFT: '软素质' }
function Status({ status }: { status: MatchStatus }) {
  const { label, className, Icon } = statuses[status]
  return <span className={`${styles.status} ${className}`}><Icon size={14} />{label}</span>
}
function Evidence({ title, assessment, resume }: { title: string; assessment: MatchAssessment; resume: ResumeData }) {
  const sections = createResumeSnapshot(resume).document.sections
  return <div className={styles.evidence}>
    <div className={styles.evidenceTitle}><h4>{title}</h4><Status status={assessment.status} /></div>
    <p>{assessment.reason}</p>
    {assessment.evidence.map((item, index) => {
      const section = sections.find(section => section.blocks.some(block => block.blockId === item.blockId))
      const block = section?.blocks.find(block => block.blockId === item.blockId)
      return <blockquote key={index}><span>{[section?.title, block?.title].filter(Boolean).join(' · ')}</span>{item.quote}</blockquote>
    })}
  </div>
}

export default function JobMatchPanel({ requirements, busy, error, onRetry, original, optimized }: {
  requirements?: RequirementMatch[]; busy: boolean; error?: string; onRetry: () => void; original: ResumeData; optimized: ResumeData
}) {
  const [version, setVersion] = useState<'before' | 'after'>('before')
  const [selectedId, setSelectedId] = useState('')
  const selected = requirements?.find(item => item.id === selectedId) || requirements?.find(item => item.before.status !== 'MATCHED') || requirements?.[0]
  return <div className={styles.matchPanel} data-testid="job-match-panel">
    <div className={styles.panelHeading}><h2>岗位匹配分析</h2><span>点击标签查看原文依据</span></div>
    {!requirements && !busy && !error && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="优化完成后，将对照岗位要求分析原稿与优化稿。" />}
    {busy && <div className={styles.matchLoading} role="status"><Spin /><strong>正在核对岗位要求与简历依据</strong><p>优化稿可先查看，分析完成后会显示在这里。</p></div>}
    {error && <Alert type="warning" showIcon title="岗位匹配暂未完成" description={<><p>{error}</p><Button onClick={onRetry} loading={busy}>重试分析</Button></>} />}
    {requirements && <>
      <Segmented block aria-label="匹配分析版本" value={version} onChange={value => setVersion(value as 'before' | 'after')}
        options={[{ label: '原简历', value: 'before' }, { label: '优化后', value: 'after' }]} />
      <div className={styles.matchLegend}><Status status="MATCHED" /><Status status="PARTIAL" /><Status status="MISMATCH" /></div>
      {requirements.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未识别到具体岗位要求，请补充完整的招聘信息后重新优化。" />}
      {(Object.keys(categories) as Array<keyof typeof categories>).map(category => {
        const items = requirements.filter(item => item.category === category)
        return items.length > 0 && <section className={styles.requirementGroup} key={category} aria-label={categories[category]}>
          <h3>{categories[category]}</h3>
          <div className={styles.tags}>{items.map(item => {
            const { Icon, className, label } = statuses[item[version].status]
            return <button type="button" key={item.id} onClick={() => setSelectedId(item.id)} aria-pressed={selected?.id === item.id}
              className={`${styles.requirementTag} ${className}`} title={`${label}，${item.priority === 'PREFERRED' ? '优先条件' : '岗位要求'}`}>
              <Icon size={15} /><span>{item.label}</span>{item.priority === 'PREFERRED' && <small>优先</small>}
            </button>
          })}</div>
        </section>
      })}
      <p className={styles.matchNote}>“未体现”表示简历没有提供依据，不代表你不具备这项能力。</p>
      {selected && <section className={styles.matchDetail} aria-label="匹配依据">
        <h3>{selected.label}{selected.priority === 'PREFERRED' && <small>优先条件</small>}</h3>
        <div className={styles.jdEvidence}><h4>岗位原文</h4><blockquote>{selected.jdEvidence}</blockquote></div>
        <Evidence title="原简历" assessment={selected.before} resume={original} />
        <Evidence title="优化后" assessment={selected.after} resume={optimized} />
      </section>}
    </>}
  </div>
}
