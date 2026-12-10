import type { RouteObject } from 'react-router'
import WorkspaceLayout from './WorkspaceLayout'
import { InterviewsPage, OverviewPage, ResumesPage } from './pages/WorkspacePages'
import GreetingsPage from './pages/GreetingsPage'
import EmailPage from './pages/EmailPage'
import ApplicationsPage from './pages/ApplicationsPage'
import ModelSettingsPage from './pages/ModelSettingsPage'
import MaterialsPage from './pages/MaterialsPage'

export const workspaceRoutes: RouteObject[] = [
  {
    path: '/workspace',
    element: <WorkspaceLayout />,
    children: [
      { index: true, element: <OverviewPage /> },
      { path: 'applications', element: <ApplicationsPage /> },
      { path: 'email', element: <EmailPage /> },
      { path: 'greetings', element: <GreetingsPage /> },
      { path: 'interviews', element: <InterviewsPage /> },
      { path: 'resumes', element: <ResumesPage /> },
      { path: 'materials', element: <MaterialsPage /> },
      { path: 'models', element: <ModelSettingsPage /> },
    ],
  },
]
