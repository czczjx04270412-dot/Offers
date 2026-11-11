import type { RouteObject } from 'react-router'
import Home from './pages/Home'

export const websiteRoutes: RouteObject[] = [
  { path: '/', element: <Home /> },
]
