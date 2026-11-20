import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { catalogFileBoundary } from './catalogFileBoundary'
import { learningEditorAssets } from '../../agent-learning/vditor-assets'
const jobRoot = path.resolve(import.meta.dirname, '../../ai-job-application')
const interviewRoot = path.resolve(import.meta.dirname, '../../ai-mock-interview')
const interviewProxy = {
  target: 'http://127.0.0.1:3001', changeOrigin: false, ws: true,
  timeout: 660_000, proxyTimeout: 660_000,
}

export default defineConfig(({ mode }) => ({
  // Discover lazy Word-export dependencies before the first click, avoiding a
  // development-server reload in the middle of a download.
  optimizeDeps: { include: ['docx', 'docx/html'] },
  plugins: [catalogFileBoundary(path.join(jobRoot, 'catalog'),
    path.resolve(import.meta.dirname, '../../ai-resume-optimization/service'),
    path.resolve(import.meta.dirname, '../../agent-learning/server')), learningEditorAssets(), react()],
  resolve: { alias: {
    '@': path.resolve(import.meta.dirname, 'src'),
    '@resume': path.resolve(import.meta.dirname, '../../ai-resume-optimization/src'),
    '@jobs': path.join(jobRoot, 'consumer/src'),
    '@interview': path.join(interviewRoot, 'consumer/src'),
    '@learning': path.resolve(import.meta.dirname, '../../agent-learning/src'),
    '@workspace': path.resolve(import.meta.dirname, '../../workspace/src'),
  }, dedupe: ['react', 'react-dom', 'react-redux', 'react-router'] },
  server: { host: '127.0.0.1', port: 5186, strictPort: true,
    fs: {
      // Keep Vite's default deny rules and block the backend through both its
      // real directory and the npm workspace link inside the allowed node_modules.
      // Catalog DTO imports are type-only and never need HTTP file access.
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**',
        '**/ai-job-application/catalog/**', '**/@knowvia/job-catalog/**',
        '**/ai-resume-optimization/service/**', '**/agent-learning/server/**', '**/agent-learning/.local/**'],
      allow: [import.meta.dirname,
      path.resolve(import.meta.dirname, '../../ai-resume-optimization'),
      path.join(jobRoot, 'consumer/src'),
      path.join(interviewRoot, 'consumer/src'),
      path.resolve(import.meta.dirname, '../../workspace/src'),
      path.resolve(import.meta.dirname, '../../agent-learning/src'),
      path.resolve(import.meta.dirname, '../../node_modules')] },
    proxy: { '^/api/agent(?:/|$)': { target: 'http://127.0.0.1:5191', changeOrigin: true, timeout: 660_000, proxyTimeout: 660_000 },
      '^/mock-interview(?:/|$)': interviewProxy,
      '^/api/applications(?:/|$)': { target: 'http://127.0.0.1:5199', changeOrigin: true, timeout: 60_000, proxyTimeout: 60_000 },
      '^/api/catalog(?:/|$)': { target: 'http://127.0.0.1:5198', changeOrigin: true, timeout: 15_000, proxyTimeout: 15_000 },
      '/api/resume': { target: loadEnv(mode, import.meta.dirname, 'RESUME_').RESUME_LOCAL_API_URL || 'http://127.0.0.1:5190',
      changeOrigin: true, timeout: 660_000, proxyTimeout: 660_000 } },
  },
  preview: { proxy: { '^/api/agent(?:/|$)': { target: 'http://127.0.0.1:5191', changeOrigin: true, timeout: 660_000, proxyTimeout: 660_000 },
    '^/mock-interview(?:/|$)': interviewProxy,
    '^/api/applications(?:/|$)': { target: 'http://127.0.0.1:5199', changeOrigin: true, timeout: 60_000, proxyTimeout: 60_000 },
    '^/api/catalog(?:/|$)': { target: 'http://127.0.0.1:5198', changeOrigin: true, timeout: 15_000, proxyTimeout: 15_000 } } },
}))
