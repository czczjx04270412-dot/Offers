import type React from 'react'
import type { BasicInfo } from '@resume/types/resume'
import { useRef } from 'react'
import { useAppDispatch, useAppSelector } from '@/shared/store/hooks'
import {
  updateBasicInfo, addEducation, updateEducation, removeEducation,
  addExperience, updateExperience, removeExperience,
  addProject, updateProject, removeProject,
  updateSkillContent, updateSelfEvaluation, updateCustomSectionTitle, updateCustomItem,
} from '@resume/store/resumeStore'
import { Input, Button } from 'antd'
import { PlusOutlined, DeleteOutlined } from '@ant-design/icons'
import styles from '@resume/components/EditPanel/index.module.less'

const { TextArea } = Input

const EditPanel: React.FC = () => {
  const dispatch = useAppDispatch()
  const activeResumeId = useAppSelector(s => s.resume.activeResumeId)
  const activeSection = useAppSelector(s => s.resume.activeSection)
  const resume = useAppSelector(s => s.resume.resumes.find(r => r.id === activeResumeId))
  const fileRef = useRef<HTMLInputElement>(null)

  if (!resume) return null
  const { basic, education, experience, projects, skillContent, selfEvaluationContent } = resume
  const sectionTitle = resume.menuSections.find(section => section.id === activeSection)?.title || ''

  // 上传图片
  const handlePhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = ev => dispatch(updateBasicInfo({ photo: ev.target?.result as string }))
    reader.readAsDataURL(file)
  }

  // 基本信息
  const renderBasicContactField = (
    label: string,
    prefixKey: keyof Pick<BasicInfo, 'emailPrefix' | 'phonePrefix' | 'locationPrefix' | 'agePrefix'>,
    valueKey: keyof Pick<BasicInfo, 'email' | 'phone' | 'location' | 'age'>,
    placeholder?: string,
  ) => (
    <div className={styles.field}>
      <label>{label}</label>
      <div className={styles.prefixedField}>
        <Input
          className={styles.prefixInput}
          value={basic[prefixKey] || ''}
          placeholder="前缀"
          onChange={e => dispatch(updateBasicInfo({ [prefixKey]: e.target.value }))}
        />
        <Input
          value={basic[valueKey] || ''}
          placeholder={placeholder}
          onChange={e => dispatch(updateBasicInfo({ [valueKey]: e.target.value }))}
        />
      </div>
    </div>
  )

  const renderSection = () => {
    if (activeSection === 'basic') return (
      <div className={styles.panel}>
        <div className={styles.sectionTitle}>基本信息</div>
        <div className={styles.field}>
          <label>头像</label>
          <div className={styles.avatarUpload} onClick={() => fileRef.current?.click()}>
            {basic.photo
              ? <img src={basic.photo} alt="avatar" className={styles.avatarImg} />
              : <span className={styles.avatarPlaceholder}>点击上传</span>
            }
          </div>
          <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handlePhoto} />
        </div>
        <div className={styles.field}><label>姓名</label><Input value={basic.name} onChange={e => dispatch(updateBasicInfo({ name: e.target.value }))} /></div>
        <div className={styles.field}><label>职位</label><Input value={basic.title} onChange={e => dispatch(updateBasicInfo({ title: e.target.value }))} /></div>
        {renderBasicContactField('邮箱', 'emailPrefix', 'email', 'zhangsan@example.com')}
        {renderBasicContactField('电话', 'phonePrefix', 'phone', '138-0000-0000')}
        {renderBasicContactField('所在地', 'locationPrefix', 'location', '北京')}
        {renderBasicContactField('年龄', 'agePrefix', 'age', '例如：24')}
      </div>
    )

    if (activeSection === 'education') return (
      <div className={styles.panel}>
        <div className={styles.sectionTitle}>教育背景</div>
        {education.map(edu => (
          <div key={edu.id} className={styles.card}>
            <div className={styles.cardHeader}>
              <span>{edu.school || '新学校'}</span>
              <button className={styles.deleteBtn} onClick={() => dispatch(removeEducation(edu.id))}><DeleteOutlined /></button>
            </div>
            <div className={styles.field}><label>学校</label><Input value={edu.school} onChange={e => dispatch(updateEducation({ id: edu.id, data: { school: e.target.value } }))} /></div>
            <div className={styles.field}><label>专业</label><Input value={edu.major} onChange={e => dispatch(updateEducation({ id: edu.id, data: { major: e.target.value } }))} /></div>
            <div className={styles.field}><label>学历</label><Input value={edu.degree} onChange={e => dispatch(updateEducation({ id: edu.id, data: { degree: e.target.value } }))} /></div>
            <div className={styles.row}>
              <div className={styles.field}><label>开始</label><Input value={edu.startDate} onChange={e => dispatch(updateEducation({ id: edu.id, data: { startDate: e.target.value } }))} placeholder="2020.09" /></div>
              <div className={styles.field}><label>结束</label><Input value={edu.endDate} onChange={e => dispatch(updateEducation({ id: edu.id, data: { endDate: e.target.value } }))} placeholder="2024.06" /></div>
            </div>
            <div className={styles.field}>
              <label>主修课程</label>
              <TextArea rows={2} value={edu.courses || ''} onChange={e => dispatch(updateEducation({ id: edu.id, data: { courses: e.target.value } }))} placeholder="数据结构、计算机网络、操作系统" />
            </div>
            <div className={styles.field}>
              <label>补充说明</label>
              <TextArea rows={3} value={edu.description || ''} onChange={event => dispatch(updateEducation({ id: edu.id, data: { description: event.target.value } }))} placeholder="核对导入的教育经历，也可补充相关说明" />
            </div>
          </div>
        ))}
        <Button icon={<PlusOutlined />} block onClick={() => dispatch(addEducation({ school: '', major: '', degree: '', startDate: '', endDate: '' }))}>添加教育经历</Button>
      </div>
    )

    if (activeSection === 'experience') return (
      <div className={styles.panel}>
        <div className={styles.sectionTitle}>工作经历</div>
        {experience.map(exp => (
          <div key={exp.id} className={styles.card}>
            <div className={styles.cardHeader}>
              <span>{exp.company || '新公司'}</span>
              <button className={styles.deleteBtn} onClick={() => dispatch(removeExperience(exp.id))}><DeleteOutlined /></button>
            </div>
            <div className={styles.field}><label>公司</label><Input value={exp.company} onChange={e => dispatch(updateExperience({ id: exp.id, data: { company: e.target.value } }))} /></div>
            <div className={styles.field}><label>职位</label><Input value={exp.position} onChange={e => dispatch(updateExperience({ id: exp.id, data: { position: e.target.value } }))} /></div>
            <div className={styles.field}><label>时间</label><Input value={exp.date} onChange={e => dispatch(updateExperience({ id: exp.id, data: { date: e.target.value } }))} placeholder="2022.07 - 至今" /></div>
            <div className={styles.field}>
              <label>描述</label>
              <TextArea rows={4} value={exp.details} onChange={e => dispatch(updateExperience({ id: exp.id, data: { details: e.target.value } }))} placeholder="支持 Markdown 语法" />
            </div>
          </div>
        ))}
        <Button icon={<PlusOutlined />} block onClick={() => dispatch(addExperience({ company: '', position: '', date: '', details: '' }))}>添加工作经历</Button>
      </div>
    )

    if (activeSection === 'projects') return (
      <div className={styles.panel}>
        <div className={styles.sectionTitle}>项目经历</div>
        {projects.map(proj => (
          <div key={proj.id} className={styles.card}>
            <div className={styles.cardHeader}>
              <span>{proj.name || '新项目'}</span>
              <button className={styles.deleteBtn} onClick={() => dispatch(removeProject(proj.id))}><DeleteOutlined /></button>
            </div>
            <div className={styles.field}><label>项目名</label><Input value={proj.name} onChange={e => dispatch(updateProject({ id: proj.id, data: { name: e.target.value } }))} /></div>
            <div className={styles.field}><label>角色</label><Input value={proj.role} onChange={e => dispatch(updateProject({ id: proj.id, data: { role: e.target.value } }))} /></div>
            <div className={styles.field}><label>链接名称</label><Input value={proj.linkLabel || ''} onChange={e => dispatch(updateProject({ id: proj.id, data: { linkLabel: e.target.value } }))} placeholder="例如：GitHub" /></div>
            <div className={styles.field}><label>项目链接</label><Input value={proj.link || ''} onChange={e => dispatch(updateProject({ id: proj.id, data: { link: e.target.value } }))} placeholder="github.com/username/project" /></div>
            <div className={styles.field}><label>时间</label><Input value={proj.date} onChange={e => dispatch(updateProject({ id: proj.id, data: { date: e.target.value } }))} /></div>
            <div className={styles.field}>
              <label>描述</label>
              <TextArea rows={4} value={proj.description} onChange={e => dispatch(updateProject({ id: proj.id, data: { description: e.target.value } }))} placeholder="支持 Markdown 语法" />
            </div>
          </div>
        ))}
        <Button icon={<PlusOutlined />} block onClick={() => dispatch(addProject({ name: '', role: '', date: '', description: '', link: '', linkLabel: '', visible: true }))}>添加项目经历</Button>
      </div>
    )

    if (activeSection === 'skills') return (
      <div className={styles.panel}>
        <div className={styles.sectionTitle}>{sectionTitle}</div>
        <div className={styles.field}>
          <label>技能描述</label>
          <TextArea rows={6} value={skillContent} onChange={e => dispatch(updateSkillContent(e.target.value))} placeholder="支持 Markdown 语法" />
        </div>
      </div>
    )

    if (activeSection === 'selfEvaluation') return (
      <div className={styles.panel}>
        <div className={styles.sectionTitle}>{sectionTitle}</div>
        <div className={styles.field}>
          <label>自我评价</label>
          <TextArea rows={6} value={selfEvaluationContent} onChange={e => dispatch(updateSelfEvaluation(e.target.value))} placeholder="支持 Markdown 语法" />
        </div>
      </div>
    )

    const customItems = resume.customData?.[activeSection]
    if (customItems) return (
      <div className={styles.panel}>
        <div className={styles.sectionTitle}>{sectionTitle || '自定义模块'}</div>
        <div className={styles.field}>
          <label htmlFor="custom-resume-section-title">模块名称</label>
          <Input id="custom-resume-section-title" value={sectionTitle} maxLength={40}
            onChange={event => dispatch(updateCustomSectionTitle({ id: activeSection, title: event.target.value }))}
            onBlur={event => dispatch(updateCustomSectionTitle({ id: activeSection, title: event.target.value.trim() || '自定义模块' }))} />
        </div>
        {customItems.map((item, index) => (
          <div className={styles.field} key={item.id}>
            <label htmlFor={`custom-${item.id}`}>{item.title || (index === 0 ? '模块内容' : `模块内容 ${index + 1}`)}</label>
            <TextArea id={`custom-${item.id}`} rows={12} value={item.description}
              onChange={event => dispatch(updateCustomItem({ sectionId: activeSection, itemId: item.id, description: event.target.value }))}
              placeholder="支持 Markdown 表格、列表和加粗" />
          </div>
        ))}
      </div>
    )
    return null
  }

  return renderSection()
}

export default EditPanel
