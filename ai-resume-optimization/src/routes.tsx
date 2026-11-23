import type { RouteObject } from 'react-router'
import ResumeLayout from './layouts/ResumeLayout'
import { ResumeImport, ResumeTemplates } from './pages/Workflow'
import CareerResumeRecovery from './pages/CareerResumeRecovery'
import OptimizePage from './pages/OptimizePage'

export const resumeOptimizationRoutes: RouteObject[] = [
  {
    element: <ResumeLayout />,
    children: [
      { path: '/resume', element: <ResumeImport /> },
      { path: '/resume/:id/templates', element: <ResumeTemplates /> },
      { path: '/resume/:id', element: <CareerResumeRecovery /> },
      { path: '/resume/:id/optimize', element: <OptimizePage /> },
    ],
  },
]
