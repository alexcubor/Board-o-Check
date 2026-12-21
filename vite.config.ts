import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { boardMcp } from './board-mcp'

export default defineConfig({
  plugins: [
    react(),
    boardMcp(),
    {
      name: 'board-desktop',
      configureServer(server) {
        server.middlewares.use('/__boardochek_ready', (_request, response) => {
          response.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' })
          response.end('board-o-check')
        })
      },
    },
  ],
  server: {
    port: 5173,
    strictPort: true,
  },
  optimizeDeps: {
    include: ['onnxruntime-web/wasm'],
  },
})
