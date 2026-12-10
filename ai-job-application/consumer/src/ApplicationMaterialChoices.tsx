import { useEffect, useState } from 'react'
import type { AutofillJobResult } from './autofillTypes'
import ApplicationMaterialForm from './ApplicationMaterialForm'
import { applicationMaterialKindLabels, listApplicationMaterials, subscribeApplicationMaterials,
  type ApplicationMaterial, type ApplicationMaterialKind } from './applicationMaterials'
import styles from './OfficialApplicationTask.module.less'

interface Props {
  ownerId: string
  offer: NonNullable<AutofillJobResult['materials']>
  disabled: boolean
  apply: (items: Pick<ApplicationMaterial, 'id' | 'revision'>[]) => void
  omit: (kind: ApplicationMaterialKind) => void
}

export default function ApplicationMaterialChoices({ ownerId, offer, disabled, apply, omit }: Props) {
  const [records, setRecords] = useState<ApplicationMaterial[]>([])
  const [selected, setSelected] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState<ApplicationMaterialKind>()
  const [error, setError] = useState('')
  useEffect(() => {
    let revision = 0
    const refresh = () => {
      const version = ++revision
      void listApplicationMaterials(ownerId).then(items => {
        if (version === revision) { setRecords(items); setError('') }
      }, () => { if (version === revision) setError('无法读取工作台资料。') })
    }
    const unsubscribe = subscribeApplicationMaterials(ownerId, refresh)
    refresh()
    return () => { revision++; unsubscribe() }
  }, [ownerId])

  const choices = records.filter(item => offer.kinds.includes(item.kind))
  const checked = choices.filter(item => selected[item.id] === item.revision)
  return <section className={styles.materials} aria-label="本岗位补充资料">
    <strong>本岗位可用的补充资料</strong>
    {offer.kinds.map(kind => <div key={kind}>
      {offer.requiredKinds && <p className={styles.step}>{applicationMaterialKindLabels[kind]} · {offer.requiredKinds.includes(kind)
        ? '官网当前有必填标记' : '官网当前未标必填'}</p>}
      {choices.filter(item => item.kind === kind).map(item => {
        const receipt = offer.results?.find(result => result.id === item.id)
        return <div key={item.id}><label>
          <input type="checkbox" checked={selected[item.id] === item.revision} disabled={disabled}
            onChange={e => {
              const revision = e.currentTarget.checked ? item.revision : ''
              setSelected(current => ({ ...current, [item.id]: revision }))
            }} />
          {item.title} <small>{applicationMaterialKindLabels[item.kind]}</small>
        </label>{receipt && <p className={receipt.completed ? styles.step : styles.problem} role="status">{receipt.message}</p>}</div>
      })}
      {editing === kind ? <ApplicationMaterialForm ownerId={ownerId} initialKind={kind} allowedKinds={[kind]}
        onCancel={() => setEditing(undefined)} onSaved={item => {
          setRecords(current => [...current.filter(row => row.id !== item.id), item])
          setSelected(current => ({ ...current, [item.id]: item.revision }))
          setEditing(undefined)
        }} /> : <button type="button" className={styles.control} disabled={disabled} onClick={() => setEditing(kind)}>添加{applicationMaterialKindLabels[kind]}</button>}
      {offer.requiredKinds && <button type="button" className={styles.control} disabled={disabled} onClick={() => {
        if (editing === kind) setEditing(undefined)
        setSelected(current => Object.fromEntries(Object.entries(current).filter(([id]) => !choices.some(item => item.id === id && item.kind === kind))))
        omit(kind)
      }}>无{applicationMaterialKindLabels[kind]}</button>}
      {offer.absences?.[kind] && <p className={offer.absences[kind].completed ? styles.step : styles.problem}
        role="status">{offer.absences[kind].message}</p>}
    </div>)}
    {error && <p className={styles.problem} role="alert">{error}</p>}
    {choices.length > 0 && <button type="button" className={styles.primary} disabled={disabled || !checked.length || !!editing}
      onClick={() => apply(checked)}>填写已勾选资料{checked.length ? `（${checked.length}）` : ''}</button>}
  </section>
}
