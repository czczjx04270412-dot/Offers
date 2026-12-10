import { createRoot } from 'react-dom/client'
import { Provider } from 'react-redux'
import { BrowserRouter } from 'react-router'
import { ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import '@fontsource-variable/geist/index.css'
import 'github-markdown-css/github-markdown.css'
import '@/shared/styles/theme.less'
import '@/shared/styles/index.less'
import '@/shared/styles/local-preview.css'
import store, { LOCAL_PREVIEW_USER_ID } from '@/shared/store'
import { loadUserResumes } from '@resume/store/resumeStore'
import { registerAutofillProfiles } from '@jobs/autofillProfiles'
import { applicationTemplateProvider, initializeApplicationTemplates } from '@workspace/adapters/applicationTemplates'
import { registerGreetingResumeSource } from '@jobs/greetings'
import { createJobGreetingSource } from '@/app/jobGreetings'
import AppRoutes from '@/app/routes'

registerAutofillProfiles(applicationTemplateProvider)
registerGreetingResumeSource(createJobGreetingSource(store.getState))

async function startPreview() {
  localStorage.setItem('userId', LOCAL_PREVIEW_USER_ID)
  await Promise.all([
    store.dispatch(loadUserResumes(LOCAL_PREVIEW_USER_ID)).unwrap(),
    initializeApplicationTemplates(),
  ])
  createRoot(document.getElementById('root')!).render(
    <Provider store={store}>
      <ConfigProvider locale={zhCN} theme={{ token: { colorPrimary: '#2e5995', borderRadius: 8 } }}>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </ConfigProvider>
    </Provider>,
  )
}

void startPreview().catch((error: unknown) => {
  const root = document.getElementById('root')!
  const message = document.createElement('p')
  message.textContent = error instanceof Error ? error.message : '页面加载失败，请重新打开。'
  root.replaceChildren(message)
})
