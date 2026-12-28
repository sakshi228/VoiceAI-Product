import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  // Where Django runs. Change it in frontend/.env (BACKEND_URL=http://127.0.0.1:8001) if port 8000 is taken.
  const backend = loadEnv(mode, process.cwd(), '').BACKEND_URL || 'http://127.0.0.1:8000'
  return {
    plugins: [react(), tailwindcss()],
    server: {
      // Any request starting with /api is forwarded to Django -> no CORS pain in dev
      proxy: {
        '/api': backend,
        // live Simulator calls (WebSocket, Django Channels)
        '/ws': { target: backend, ws: true },
      },
    },
  }
})
