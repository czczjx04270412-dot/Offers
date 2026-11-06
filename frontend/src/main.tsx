import { createRoot } from 'react-dom/client'
import { Provider } from 'react-redux'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import '@fontsource-variable/geist/index.css'
import 'github-markdown-css/github-markdown.css'
import './styles/theme.less'
import './index.less'
import './local-preview.css'
import store, { LOCAL_PREVIEW_USER_ID } from './store'
import { loadUserResumes } from './store/modules/resumeStore'
import CareerLayout, { CareerPlaceholder } from './pages/Career/Layout'
import { ResumeImport, ResumeTemplates } from './pages/Resume/Workflow'
import Workbench from './pages/Resume/components/Workbench'
import OptimizePage from './pages/Resume/OptimizePage'
import Home from './pages/Home'

async function startPreview() {
  localStorage.setItem('userId', LOCAL_PREVIEW_USER_ID)
  await store.dispatch(loadUserResumes(LOCAL_PREVIEW_USER_ID)).unwrap()
  createRoot(document.getElementById('root')!).render(
    <Provider store={store}>
      <ConfigProvider locale={zhCN} theme={{ token: { colorPrimary: '#2e5995', borderRadius: 8 } }}>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route element={<CareerLayout />}>
              <Route path="/resume" element={<ResumeImport />} />
              <Route path="/resume/:id/templates" element={<ResumeTemplates />} />
              <Route path="/resume/:id" element={<Workbench />} />
              <Route path="/resume/:id/optimize" element={<OptimizePage />} />
              <Route path="/interview" element={<CareerPlaceholder title="模拟面试" />} />
              <Route path="/interview-assistant" element={<CareerPlaceholder title="辅助面试" />} />
              <Route path="/applications" element={<CareerPlaceholder title="网申投递" />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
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
