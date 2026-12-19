import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))

// main and preload only: the React renderer is gone (owner, 2026-12-20). The window is the MyGo
// app; a phone's page is its web build (scripts/lan-page-build.mjs → out/lan-page).
// electron-builder still packs out/ (package.json's main is out/main/index.js).
export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: path.join(root, 'src/main/index.ts'),
          'storage-gc-worker': path.join(root, 'src/main/storage-gc-worker-entry.ts')
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        // The window's bridge, and the one a guest machine's <webview> gets (shared/machine-guest.ts).
        input: {
          index: path.join(root, 'src/preload/index.ts'),
          'machine-guest': path.join(root, 'src/preload/machine-guest.ts'),
          // The System Settings guide's panel (main/settings-guide-window.ts).
          'settings-guide': path.join(root, 'src/preload/settings-guide.ts')
        },
        output: { format: 'cjs' }
      }
    }
  }
})
