import { Navigate, useRoutes, type RouteObject } from 'react-router'
import { websiteRoutes } from '@/modules/website/routes'
import { resumeOptimizationRoutes } from '@resume/routes'
import { jobApplicationRoutes } from '@jobs/routes'
import { mockInterviewRoutes } from '@interview/routes'
import { workspaceRoutes } from '@workspace/routes'
import { agentLearningRoutes } from '@learning/routes'
import FeaturePlaceholder from '@/shared/components/FeaturePlaceholder'

const routes: RouteObject[] = [
  ...websiteRoutes,
  ...resumeOptimizationRoutes,
  ...jobApplicationRoutes,
  ...mockInterviewRoutes,
  ...workspaceRoutes,
  ...agentLearningRoutes,
  { path: '/interview-assistant', element: <FeaturePlaceholder title="辅助面试" /> },
  { path: '*', element: <Navigate to="/" replace /> },
]

export default function AppRoutes() {
  return useRoutes(routes)
}
