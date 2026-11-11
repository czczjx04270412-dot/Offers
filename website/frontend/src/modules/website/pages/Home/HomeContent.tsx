import { useRef, useState, type KeyboardEvent } from 'react'
import { AudioLines, FileText, MessagesSquare, Send, Check, PanelLeft, SlidersHorizontal } from 'lucide-react'
import styles from '@/modules/website/pages/Home/HomeContent.module.less'

// Descriptions stay empty until the owner supplies approved introduction copy.
// These presentation tabs never navigate or invoke a product/API workflow.
const tools = [
  { id: 'resume', name: 'AI 简历优化', english: 'Resume', icon: FileText, description: '' },
  { id: 'assist', name: 'AI 辅助面试', english: 'Assist', icon: AudioLines, description: '' },
  { id: 'interview', name: 'AI 模拟面试', english: 'Interview', icon: MessagesSquare, description: '' },
  { id: 'apply', name: 'AI 网申投递', english: 'Apply', icon: Send, description: '' },
] as const

const steps = ['上传简历', '选择模板', '针对岗位优化', '编辑与导出']
const resources = [
  { title: '简历模板', english: 'Resume templates' },
  { title: '面试准备', english: 'Interview preparation' },
  { title: '求职指南', english: 'Career resources' },
]
const questions = [
  '如何开始使用简历优化？',
  '可以上传哪些格式的简历？',
  '优化后还能继续编辑简历吗？',
  '如何导出完成后的简历？',
]

function ResumePreview() {
  return <div className={styles.editorPreview} aria-hidden="true">
    <div className={styles.editorBar}><span><FileText size={15} /> 简历编辑器</span><span className={styles.pdfLabel}>PDF</span></div>
    <div className={styles.editorBody}>
      <div className={styles.editorSidebar}>
        <div className={styles.sidebarHeading}><PanelLeft size={13} /> 布局</div>
        {['基本信息', '教育背景', '项目经历', '专业技能'].map((label, index) => <div key={label} className={index === 2 ? styles.sectionSelected : styles.sectionLabel}><span />{label}</div>)}
        <div className={styles.previewSettings}><SlidersHorizontal size={13} /> 排版</div>
        <div className={styles.swatches}><i /><i /><i /><i /></div>
      </div>
      <div className={styles.sheetArea}>
        <div className={styles.resumeSheet}>
          <div className={styles.sheetHeading}>个人简历<span>RESUME</span></div>
          <div className={styles.contactLines}><i /><i /></div>
          {['教育背景', '项目经历', '专业技能'].map((title, index) => <div key={title} className={styles.sheetSection}>
            <div className={styles.sheetSectionTitle}>{title}</div>
            <div className={index === 1 ? styles.highlightLines : styles.sheetLines}><i /><i /><i /></div>
          </div>)}
        </div>
      </div>
    </div>
  </div>
}

export default function HomeContent() {
  const [active, setActive] = useState(0)
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const selected = tools[active]
  const SelectedIcon = selected.icon

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index
    if (event.key === 'ArrowRight') next = (index + 1) % tools.length
    else if (event.key === 'ArrowLeft') next = (index + tools.length - 1) % tools.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = tools.length - 1
    else return
    event.preventDefault()
    setActive(next)
    tabRefs.current[next]?.focus()
  }

  return <div className={styles.content}>
    <section id="tools" className={`${styles.section} ${styles.toolsSection}`} aria-labelledby="tools-heading">
      <div className={styles.sectionHeading}>
        <h1 id="tools-heading">AI 求职工具</h1>
        <div className={styles.introduction} data-copy-slot="tools-introduction" />
      </div>
      <div className={styles.tabs} role="tablist" aria-label="工具展示">
        {tools.map((tool, index) => <button key={tool.id} ref={element => { tabRefs.current[index] = element }}
          id={`tool-tab-${tool.id}`} role="tab" type="button" aria-selected={active === index}
          aria-controls="tool-panel" tabIndex={active === index ? 0 : -1}
          className={active === index ? styles.activeTab : styles.tab}
          onClick={() => setActive(index)} onKeyDown={event => onTabKeyDown(event, index)}>
          <tool.icon size={20} strokeWidth={1.6} /><span>{tool.name}</span>
        </button>)}
      </div>
      <div className={styles.toolPanel} role="tabpanel" id="tool-panel" aria-labelledby={`tool-tab-${selected.id}`} tabIndex={0}>
        <div className={styles.toolCopy}>
          <h2>{selected.name}</h2>
          <div className={styles.toolDescription} data-copy-slot={`${selected.id}-introduction`}>{selected.description}</div>
          {selected.id === 'resume' ? <ul className={styles.knownFeatures}>
            {['岗位匹配分析', '优化前后对比', '个性化排版'].map(item => <li key={item}><Check size={15} strokeWidth={1.7} />{item}</li>)}
          </ul> : <div className={styles.featureSpace} />}
          <span className={styles.toolWord} aria-hidden="true">{selected.english}</span>
        </div>
        <div className={styles.visualArea}>
          {selected.id === 'resume' ? <><span className={styles.visualCaption}>界面示意</span><ResumePreview /></> :
            <div className={styles.emptyPreview} data-copy-slot={`${selected.id}-preview`} aria-label={`${selected.name}展示`}>
              <SelectedIcon size={88} strokeWidth={.7} aria-hidden="true" />
            </div>}
        </div>
      </div>
    </section>

    <section className={styles.processBand} aria-labelledby="process-heading">
      <div className={styles.section}>
        <div className={styles.sectionHeading}><h2 id="process-heading">从一份简历开始</h2><div className={styles.introduction} data-copy-slot="process-introduction" /></div>
        <ol className={styles.steps}>
          {steps.map((step, index) => <li key={step}>
            <div className={styles.stepTrack}><span>{index + 1}</span><i /></div>
            <h3>{step}</h3><div className={styles.stepDescription} data-copy-slot={`step-${index + 1}`} />
          </li>)}
        </ol>
      </div>
    </section>

    <section className={`${styles.section} ${styles.resourcesSection}`} aria-labelledby="resources-heading">
      <div className={styles.sectionHeading}><h2 id="resources-heading">求职资源</h2><div className={styles.introduction} data-copy-slot="resources-introduction" /></div>
      <div className={styles.resources}>
        {resources.map((resource, index) => <article key={resource.title} className={styles.resource}>
          <div className={styles.resourceTitle}><h3>{resource.title}</h3><span>{resource.english}</span></div>
          <div className={styles.resourceSpace} data-copy-slot={`resource-${index}`} />
        </article>)}
      </div>
    </section>

    <section className={`${styles.section} ${styles.faqSection}`} aria-labelledby="faq-heading">
      <div className={styles.faqHeading}><h2 id="faq-heading">常见问题</h2><div className={styles.introduction} data-copy-slot="faq-introduction" /></div>
      <div className={styles.questions}>
        {questions.map((question, index) => <article key={question} className={styles.question}>
          <h3>{question}</h3><div className={styles.answerSpace} data-copy-slot={`faq-answer-${index}`} />
        </article>)}
      </div>
    </section>

    <section className={`${styles.section} ${styles.aboutSection}`} aria-labelledby="about-heading">
      <h2 id="about-heading">关于 KNOWVIA</h2>
      <div className={styles.aboutSpace} data-copy-slot="about-introduction" />
    </section>

    <footer className={styles.footer}>
      <div className={styles.footerInner}>
        <div className={styles.footerTop}>
          <div className={styles.footerBrand}><img src="/imgs/knowvia-logo.png" alt="KNOWVIA 标识" /><div data-copy-slot="footer-introduction" /></div>
          <div className={styles.footerGroup}><h3>产品</h3>{tools.map(tool => <span key={tool.id}>{tool.name}</span>)}</div>
          <div className={styles.footerGroup}><h3>支持</h3><span>使用指南</span><span>常见问题</span><span>联系我们</span></div>
          <div className={styles.footerGroup}><h3>关于</h3><span>关于我们</span><span>用户协议</span><span>隐私政策</span></div>
        </div>
        <div className={styles.footerBottom}><span>© KNOWVIA</span><span>简历 · 面试 · 求职</span></div>
      </div>
    </footer>
  </div>
}
