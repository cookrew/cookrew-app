// Serve the share-sheet harness alone (no app, no main process). See main.tsx.
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import react from '@vitejs/plugin-react'

export default {
  root: path.dirname(fileURLToPath(import.meta.url)),
  plugins: [react()],
  server: { port: 5397, strictPort: true, host: '127.0.0.1', hmr: false, watch: null }
}
