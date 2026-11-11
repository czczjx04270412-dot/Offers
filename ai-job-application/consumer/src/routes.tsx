import type { RouteObject } from 'react-router'
import JobSearch from './JobSearch'

export const jobApplicationRoutes: RouteObject[] = [
  { path: '/applications', element: <JobSearch /> },
]
