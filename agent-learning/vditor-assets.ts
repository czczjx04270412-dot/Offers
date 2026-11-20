import { createRequire } from 'node:module'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'

const prefix = '/vendor/agent-learning/vditor/'
const require = createRequire(import.meta.url)
const packageRoot = path.dirname(require.resolve('vditor/package.json'))
const modulePublic = path.resolve(import.meta.dirname, 'public')
const runtimeExtensions = new Set(['.js', '.css', '.svg', '.png', '.jpg', '.woff', '.woff2', '.ttf', '.wasm', '.json'])
const contentTypes: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.wasm': 'application/wasm' }

function runtimeFiles(directory: string): string[] {
  return readdirSync(directory).flatMap(name => {
    const file = path.join(directory, name)
    return statSync(file).isDirectory() ? runtimeFiles(file) : runtimeExtensions.has(path.extname(file)) ? [file] : []
  })
}

// The editor loads Lute, language packs and diagram scripts dynamically.
// Serve the installed package in development and emit the same files on build.
export function learningEditorAssets(): Plugin {
  return {
    name: 'knowvia-learning-editor-assets',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url?.startsWith('/imgs/agent-learning/')) {
          try {
            const file = path.resolve(modulePublic, '.' + decodeURIComponent(request.url.split('?')[0]))
            if (!file.startsWith(path.join(modulePublic, 'imgs/agent-learning') + path.sep) || !['.png', '.jpg'].includes(path.extname(file))) {
              response.statusCode = 403; response.end(); return
            }
            response.setHeader('Content-Type', path.extname(file) === '.png' ? 'image/png' : 'image/jpeg')
            response.end(readFileSync(file))
          } catch { response.statusCode = 404; response.end() }
          return
        }
        if (!request.url?.startsWith(prefix)) { next(); return }
        try {
          const relative = decodeURIComponent(request.url.split('?')[0].slice(prefix.length))
          const file = path.resolve(packageRoot, relative)
          if (!file.startsWith(path.join(packageRoot, 'dist') + path.sep) || !runtimeExtensions.has(path.extname(file))) {
            response.statusCode = 403; response.end(); return
          }
          response.setHeader('Content-Type', contentTypes[path.extname(file)] || 'application/octet-stream')
          response.end(readFileSync(file))
        } catch { response.statusCode = 404; response.end() }
      })
    },
    generateBundle() {
      for (const file of runtimeFiles(modulePublic)) {
        this.emitFile({ type: 'asset', fileName: path.relative(modulePublic, file).split(path.sep).join('/'), source: readFileSync(file) })
      }
      for (const file of runtimeFiles(path.join(packageRoot, 'dist'))) {
        this.emitFile({ type: 'asset', fileName: prefix.slice(1) + path.relative(packageRoot, file).split(path.sep).join('/'), source: readFileSync(file) })
      }
    },
  }
}
