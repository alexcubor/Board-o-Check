import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { boardMcp } from './board-mcp'

export default defineConfig({
  plugins: [react(), boardMcp()],
  server: {
    port: 5173,
    strictPort: true,
  },
})
