import { useAppSelector } from '../../store/hooks'

export default function PersonalSaveStatus(_props: { kind: 'workspace'; notifyUnconfigured?: boolean }) {
  const { syncStatus, syncError } = useAppSelector(state => state.path)
  const labels = {
    loading: '正在加载学习记录', pending: '修改待保存', saving: '正在保存',
    saved: '学习记录已保存', error: '本地修改已保留，请重试保存', conflict: '存在其他页面的修改，请处理冲突',
  }
  return <span role="status" aria-label="学习规划保存状态" title={syncError}>{labels[syncStatus]}</span>
}
