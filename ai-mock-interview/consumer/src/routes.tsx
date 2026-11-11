import type { RouteObject } from 'react-router'
import InterviewPortal from './InterviewPortal'

export const mockInterviewRoutes: RouteObject[] = [
  { path: '/interview', element: <InterviewPortal /> },
]
