import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  resolve: { alias: {
    '@': path.resolve(import.meta.dirname, 'src'),
    '@resume': path.resolve(import.meta.dirname, '../ai-resume-optimization/src'),
  }, dedupe: ['react', 'react-dom', 'react-redux', 'react-router'] },
  server: { host: '127.0.0.1', port: 5186, strictPort: true,
    fs: { allow: [import.meta.dirname, path.resolve(import.meta.dirname, '../ai-resume-optimization'), path.resolve(import.meta.dirname, '../node_modules')] },
    proxy: { '/api/resume': { target: loadEnv(mode, import.meta.dirname, 'RESUME_').RESUME_LOCAL_API_URL || 'http://127.0.0.1:5190', changeOrigin: true, timeout: 660_000, proxyTimeout: 660_000 } },
  },
}))
