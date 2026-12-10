import { useState, type ReactNode } from 'react'
import { Button, Dropdown, Input, Modal, message } from 'antd'
import { DeleteOutlined, DownOutlined, EllipsisOutlined, FolderOutlined, PlusOutlined, RightOutlined } from '@ant-design/icons'
import { useNavigate, useSearchParams } from 'react-router'
import { addChatProject, deleteChatProject } from '@learning/api/projects'
import type { IChatProject, IChatSession } from '@learning/types/chat'
import { newDraftScope, sessionDraftScope } from '@learning/store/modules/chatDrafts'
import { discardChatDrafts } from '../ChatAttachments/useChatDraft'
import styles from './index.module.less'

export default function Projects({ projects, sessions, activeSession, onRefresh, onNewChat, renderSession }: {
  projects: IChatProject[]; sessions: IChatSession[]; activeSession: string
  onRefresh: () => Promise<void>; onNewChat: (projectId: string) => void
  renderSession: (session: IChatSession) => ReactNode
}) {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [deleting, setDeleting] = useState<IChatProject>()
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (!name.trim() || busy) return
    setBusy(true)
    try { const project = await addChatProject(name.trim()); await onRefresh(); setAdding(false); setName(''); onNewChat(project.id) }
    catch (error) { message.error(error instanceof Error ? error.message : '项目创建失败，请重试') }
    finally { setBusy(false) }
  }
  const remove = async () => {
    if (!deleting || busy) return
    setBusy(true)
    try {
      await deleteChatProject(deleting.id)
      const projectSessions = sessions.filter(session => session.project_id === deleting.id)
      discardChatDrafts(newDraftScope(deleting.id), ...projectSessions.map(session => sessionDraftScope(session.uuid)))
      if (searchParams.get('project') === deleting.id || sessions.some(session => session.project_id === deleting.id && session.uuid === activeSession)) navigate('/agent-learning/chat')
      setDeleting(undefined); await onRefresh()
    } catch (error) { message.error(error instanceof Error ? error.message : '项目删除失败，请重试') }
    finally { setBusy(false) }
  }
  return <section aria-label="项目" className={styles.projects}>
    <div className={styles.heading}><span>项目</span><Button type="text" size="small" icon={<PlusOutlined />} aria-label="添加项目" onClick={() => setAdding(true)} /></div>
    {projects.map(project => {
      const children = sessions.filter(session => session.project_id === project.id)
      return <section key={project.id} aria-label={`${project.name}项目`}>
        <div className={styles.projectRow}>
          <button className={styles.projectName} aria-expanded={!collapsed[project.id]} onClick={() => setCollapsed(previous => ({ ...previous, [project.id]: !previous[project.id] }))}>
            {collapsed[project.id] ? <RightOutlined /> : <DownOutlined />}<FolderOutlined /><span>{project.name}</span>
          </button>
          <Dropdown trigger={['click']} menu={{ items: [
            { key: 'chat', label: '新建对话', icon: <PlusOutlined />, onClick: () => onNewChat(project.id) },
            ...(project.kind === 'resume' || children.some(session => session.career_task_id) ? [{ key: 'resume', label: '添加简历', onClick: () => navigate('/resume') }] : []),
            { key: 'delete', label: '删除项目', danger: true, icon: <DeleteOutlined />, onClick: () => setDeleting(project) },
          ] }}><button className={styles.more} aria-label={`${project.name}项目操作`}><EllipsisOutlined /></button></Dropdown>
        </div>
        {!collapsed[project.id] && <div className={styles.sessions}>{children.map(renderSession)}
          {!children.length && <button className={styles.empty} onClick={() => onNewChat(project.id)}>新建对话</button>}
        </div>}
      </section>
    })}
    <Modal title="添加项目" open={adding} onCancel={() => setAdding(false)} onOk={() => void submit()} okText="创建" cancelText="取消" confirmLoading={busy} okButtonProps={{ disabled: !name.trim(), 'aria-label': '创建项目' }}>
      <Input autoFocus aria-label="项目名称" placeholder="项目名称" value={name} maxLength={100} onChange={event => setName(event.target.value)} onPressEnter={() => void submit()} />
    </Modal>
    <Modal title={`删除项目「${deleting?.name || ''}」`} open={!!deleting} onCancel={() => setDeleting(undefined)} onOk={() => void remove()} okText="删除项目" cancelText="取消" confirmLoading={busy} okButtonProps={{ danger: true }}>
      <p>将删除这个项目中的对话和补充记录。已经上传的简历和简历编辑器中的内容会保留。</p>
    </Modal>
  </section>
}
