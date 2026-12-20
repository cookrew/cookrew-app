import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))

// The daemon bundles these (scripts/daemon-build.mjs), so they are devDependencies and ship in no
// package; out/main keeps them external as it always did. Nothing packaged runs out/main.
const daemonBundled = ['@sentry/core', '@xterm/addon-serialize', '@xterm/headless', 'e2b', 'electron-updater', 'pinyin-pro', 'qrcode-terminal', 'viem', 'werift']

// main and preload only: the React renderer is gone (owner, 2026-12-20). The window is the MyGo
// app; a phone's page is its web build (scripts/lan-page-build.mjs → out/lan-page).
// electron-builder still packs out/ (package.json's main is out/main/index.js).
export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ include: daemonBundled })],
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
    plugins: [externalizeDepsPlugin({ include: daemonBundled })],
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
