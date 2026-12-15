import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

/** Where `npm run dev:server` (or Docker) listens. */
const API_TARGET = process.env.CUTLIST_API_URL ?? 'http://127.0.0.1:8787'

/**
 * Answers /api/health itself, so a stopped API server is an ordinary
 * "not available" reply for the app instead of a failed proxy request.
 */
function apiHealth(target: string): Plugin {
  return {
    name: 'cutlist-api-health',
    configureServer(server) {
      server.middlewares.use('/api/health', (_request, reply) => {
        const send = (body: unknown) => {
          reply.setHeader('Content-Type', 'application/json')
          reply.setHeader('Cache-Control', 'no-store')
          reply.end(JSON.stringify(body))
        }
        fetch(`${target}/api/health`, { signal: AbortSignal.timeout(1_500) })
          .then((response) => (response.ok ? response.json() : { available: false }))
          .then(send)
          .catch(() => send({ available: false }))
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), apiHealth(API_TARGET)],
  server: {
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: true },
    },
  },
})
