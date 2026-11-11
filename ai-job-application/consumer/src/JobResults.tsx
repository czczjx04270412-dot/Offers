import type { ReactNode } from 'react'
import { ArrowUpRight } from 'lucide-react'
import type { SearchResultRow } from './catalogViewModel'
import styles from './JobSearch.module.less'

function ResultLink({ job, children }: { job: SearchResultRow; children: ReactNode }) {
  return job.href ? <a href={job.href} title={job.source} target="_blank" rel="noopener noreferrer" className={styles.externalLink}>{children}<ArrowUpRight size={14} aria-hidden="true" /></a>
    : <span className={styles.muted}>{children}</span>
}

export default function JobResults({ jobs, sort }: { jobs: SearchResultRow[]; sort?: string }) {
  return <>
    <div className={styles.tableScroll} tabIndex={0} role="region" aria-label="岗位结果表格，可横向滚动">
      <table className={styles.table}>
        <thead><tr>{['职位', '薪资', '公司名称', '企业类别', '行业类别', '城市', '学历要求', '届数', '截止时间', '投递地址'].map(name => <th key={name} scope="col" aria-sort={name === '薪资' && sort === 'salary_desc' ? 'descending' : undefined}>{name}</th>)}</tr></thead>
        <tbody>{jobs.map(job => <tr key={job.key}>
          <td><div className={styles.jobTitle}><ResultLink job={job}>{job.title}</ResultLink></div><div className={styles.jobMeta}><span>{job.jobType}</span></div></td>
          <td className={styles.salaryValue}>{job.salary}</td>
          <td className={styles.companyName}>{job.company}</td>
          <td>{job.companySource ? <a className={styles.companyTag} href={job.companySource} target="_blank" rel="noopener noreferrer" title={job.companyFocus}>{job.companyType} ↗</a> : <span className={styles.muted}>{job.companyType}</span>}</td>
          <td>{job.industry}</td><td>{job.city}</td><td title={job.educationRaw}>{job.education}</td>
          <td title={job.graduationHint}>{job.graduateYear ? `${job.graduateYear}届` : '未知'}</td><td className={styles.date}>{job.deadline}</td>
          <td>{job.href ? <ResultLink job={job}>{job.linkLabel}</ResultLink> : <span className={styles.muted}>未知</span>}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <div className={styles.mobileJobs}>{jobs.map(job => <article key={job.key} className={styles.mobileJob}>
      <div className={styles.mobileTitle}><h3>{job.title}</h3><strong>{job.salary}</strong></div>
      <p>{job.company}</p><div className={styles.mobileMeta}><span>{job.city}</span><span title={job.educationRaw}>{job.education}</span><span>{job.jobType}</span></div>
      <dl><div><dt>企业类别</dt><dd>{job.companyType}</dd></div><div><dt>行业</dt><dd>{job.industry}</dd></div><div><dt>截止时间</dt><dd>{job.deadline}</dd></div><div><dt>届数</dt><dd title={job.graduationHint}>{job.graduateYear ? `${job.graduateYear}届` : '未知'}</dd></div></dl>
      {job.href ? <ResultLink job={job}>{job.linkLabel}</ResultLink> : <span className={styles.muted}>未知</span>}
    </article>)}</div>
  </>
}
