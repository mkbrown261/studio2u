import build from '@hono/vite-build/cloudflare-pages'
import devServer from '@hono/vite-dev-server'
import adapter from '@hono/vite-dev-server/cloudflare'
import { defineConfig } from 'vite'
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

// Build identity served at /version and /healthz (semantic version + git SHA).
const pkg = JSON.parse(readFileSync('./package.json', 'utf8'))
let sha = process.env.GITHUB_SHA || process.env.CF_PAGES_COMMIT_SHA || ''
try { sha = sha || execSync('git rev-parse --short HEAD').toString().trim() } catch { sha = sha || 'unknown' }

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_SHA__: JSON.stringify(sha.slice(0, 12)),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString())
  },
  plugins: [
    build(),
    devServer({
      adapter,
      entry: 'src/index.tsx'
    })
  ]
})
