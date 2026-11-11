import { Navigate, useRoutes } from 'react-router'
import { resumeOptimizationRoutes } from '@resume/routes'
import FeaturePlaceholder from '@/shared/components/FeaturePlaceholder'
export default function AppRoutes() {
  return useRoutes([
    ...resumeOptimizationRoutes,
    { path: '/applications', element: <FeaturePlaceholder title="网申投递 · 请使用 main 完整官网" /> },
    { path: '/interview', element: <FeaturePlaceholder title="模拟面试 · 请使用 main 完整官网" /> },
    { path: '/interview-assistant', element: <FeaturePlaceholder title="辅助面试 · 请使用 main 完整官网" /> },
    { path: '*', element: <Navigate to="/resume" replace /> },
  ])
}
