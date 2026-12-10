import { useState } from 'react'
import type { AutofillEducation, AutofillProfile } from '@jobs/autofillTypes'
import type { useApplicationTemplates } from '../adapters/applicationTemplates'
import styles from '../Workspace.module.less'

type Library = ReturnType<typeof useApplicationTemplates>

const contactFields = [
  ['name', '姓名'], ['phone', '手机'], ['email', '邮箱'], ['age', '年龄'], ['birthDate', '出生日期'],
] as const

const educationFields = [
  ['school', '学校'], ['major', '专业'], ['degree', '学历'], ['startDate', '入学时间'], ['endDate', '毕业时间'],
] as const

export default function ApplicationTemplateReview({ template, saveProfile, onClose }: {
  template: Library['templates'][number]
  saveProfile: Library['saveProfile']
  onClose: (saved: boolean) => void
}) {
  const [revision] = useState(template.revision)
  const [profile, setProfile] = useState<AutofillProfile>(template.profile)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  function updateEducation(id: string, fields: Partial<AutofillEducation>) {
    setProfile((prev) => ({
      ...prev,
      education: prev.education.map((row) => row.id === id ? { ...row, ...fields } : row),
    }))
  }

  return (
    <form className={styles.templateReview} onSubmit={async (event) => {
      event.preventDefault()
      if (saving) return
      setSaving(true)
      setError('')
      try {
        await saveProfile(template.id, revision, profile)
        onClose(true)
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : '资料保存失败，请重试。')
      } finally {
        setSaving(false)
      }
    }}>
      <h3>核对投递资料</h3>
      <p>{template.filename}</p>
      <fieldset disabled={saving} className={styles.templateFields}>
        <legend>基本信息</legend>
        {contactFields.map(([key, label]) => (
          <label key={key}>{label}
            <input value={profile[key]} type={key === 'email' ? 'email' : key === 'phone' ? 'tel' : 'text'}
              onChange={(event) => setProfile({ ...profile, [key]: event.target.value })} />
          </label>
        ))}
      </fieldset>
      {profile.education.map((row, i) => (
        <fieldset key={row.id} disabled={saving} className={styles.templateFields}>
          <legend>教育经历 {i + 1}</legend>
          {educationFields.map(([key, label]) => (
            <label key={key}>{label}
              <input value={row[key]} onChange={(event) => updateEducation(row.id, { [key]: event.target.value })} />
            </label>
          ))}
          <button type="button" className={styles.textButton} onClick={() => setProfile({
            ...profile, education: profile.education.filter((entry) => entry.id !== row.id),
          })}>移除这段经历</button>
        </fieldset>
      ))}
      <button type="button" className={styles.textButton} disabled={saving} onClick={() => setProfile({
        ...profile,
        education: [...profile.education, { id: crypto.randomUUID(), school: '', major: '', degree: '', startDate: '', endDate: '' }],
      })}>添加教育经历</button>
      {error && <p role="alert" className={styles.templateError}>{error}</p>}
      <div className={styles.templateActions}>
        <button type="submit" className={styles.primaryButton} disabled={saving}>{saving ? '保存中…' : '确认并保存'}</button>
        <button type="button" className={styles.secondaryButton} disabled={saving} onClick={() => onClose(false)}>取消</button>
      </div>
    </form>
  )
}
