import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))

// The daemon bundles these (scripts/daemon-build.mjs), so they are devDependencies and ship in no
// package; out/main keeps them external as it always did. Nothing packaged runs out/main.
const daemonBundled = ['@sentry/core', '@xterm/addon-serialize', '@xterm/headless', 'e2b', 'electron-updater', 'pinyin-pro', 'qrcode-terminal', 'viem', 'werift']

// main only: the React renderer is gone (owner, 2026-12-20). The window is the MyGo
// app; a phone's page is its web build (scripts/lan-page-build.mjs → out/lan-page).
// electron-builder packs out/ but not out/main (electron-builder.yml).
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
  }
  // No preload: nothing loads a page in an Electron window any more (all three
  // platforms pack the MyGo app). main still names '../preload/index.cjs' on its
  // owner window, because that path is how the daemon's shim tells the owner
  // window apart (daemon/electron-shim.ts · isOwnerWindowOptions).
})
