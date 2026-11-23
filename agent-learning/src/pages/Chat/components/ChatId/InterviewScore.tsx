import meter from '../CareerCoach/index.module.less'
import styles from './index.module.less'

const labels = {
  consistency: '前后一致', logic: '逻辑结构', expression: '表达清晰', relevance: '答题贴合',
}
export type InterviewPracticeScore = {
  initial: number
  current: number
  dimensions: { dimension: keyof typeof labels; initial: number; current: number }[]
}

export default function InterviewScore({ score }: { score: InterviewPracticeScore }) {
  const change = score.current - score.initial
  return <div className={styles.studyScore}>
    <div className={meter.scoreHeading}>
      <span>复盘练习分</span><span><strong>{score.current}</strong> <small>/ 100</small></span>
    </div>
    <div role="meter" aria-label="面试复盘练习分" aria-valuemin={0} aria-valuemax={100} aria-valuenow={score.current} className={meter.scoreTrack}>
      <span className={meter.scoreFill} style={{ width: score.current + '%' }} />
      <span className={meter.scoreBaseline} style={{ left: score.initial + '%' }} />
    </div>
    <div className={meter.scoreCaption}>
      <span>初始 {score.initial} 分</span>{change !== 0 && <span>{change > 0 ? '+' : ''}{change} 分</span>}
    </div>
    <details>
      <summary>评分明细</summary>
      <div className={styles.studyScoreDetails}>
        <p>根据原回答和重答的文字评估，四项等权。</p>
        <dl>{score.dimensions.map(({ dimension, initial, current }) => <div key={dimension}>
          <dt>{labels[dimension]}</dt><dd>{initial} → {current}</dd>
        </div>)}</dl>
      </div>
    </details>
  </div>
}
