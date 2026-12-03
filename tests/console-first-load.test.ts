import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * THE MACHINES LEVEL LOADS WITHOUT THE APP. The console's entry draws the way
 * in and the account's machines; one machine is the whole app (the canvas,
 * the terminal, the transcript) and is a chunk asked for later. That only
 * holds while nothing the entry imports STATICALLY reaches the app, so the
 * entry's static import graph is walked here and held to that.
 */

const SRC = path.join(__dirname, '..', 'src')
const ENTRY = path.join(SRC, 'renderer', 'src', 'console-main.tsx')

const resolveLocal = (from: string, spec: string): string | null => {
  const base = path.resolve(path.dirname(from), spec)
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return null
}

/** Static imports only: `import x from`, `import 'x'`, `export … from`. A dynamic `import(` is a chunk boundary. */
function staticImports(file: string): { local: string[]; packages: string[] } {
  const text = readFileSync(file, 'utf8')
  const local: string[] = []
  const packages: string[] = []
  const pattern = /^\s*(?:import|export)\s+(?!type\b)(?:[^'"()]*?\sfrom\s+)?['"]([^'"]+)['"]/gm
  for (const match of text.matchAll(pattern)) {
    const spec = match[1]
    if (!spec.startsWith('.')) packages.push(spec)
    else if (!/\.css$/.test(spec)) {
      const found = resolveLocal(file, spec)
      // An import this walk cannot follow is a part of the graph it has not looked at: that fails, it is not skipped.
      if (found === null) throw new Error(`cannot follow ${spec} from ${path.relative(SRC, file)}`)
      local.push(found)
    }
  }
  return { local, packages }
}

function closure(entry: string): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>()
  const packages = new Set<string>()
  const walk = (file: string): void => {
    if (files.has(file)) return
    files.add(file)
    const found = staticImports(file)
    found.packages.forEach((name) => packages.add(name))
    found.local.forEach(walk)
  }
  walk(entry)
  return { files, packages }
}

describe('what the console loads before anyone opens a machine', () => {
  const { files, packages } = closure(ENTRY)
  const names = [...files].map((file) => path.relative(SRC, file).split(path.sep).join('/'))

  it('is the console’s own levels and the plumbing they need', () => {
    expect(names).toContain('renderer/src/console/console-wiring.ts')
    expect(names).toContain('renderer/src/console/ConsoleShell.tsx')
    expect(names).toContain('renderer/src/console/ConsoleDevicesView.tsx')
  })

  it('is not the app: no canvas, no api object, no terminal, no transcript', () => {
    for (const heavy of [
      'renderer/src/App.tsx',
      'renderer/src/api.ts',
      'renderer/src/remote-api.ts',
      'renderer/src/demo-api.ts',
      'renderer/src/TerminalOverlay.tsx',
      'renderer/src/TranscriptView.tsx',
      'renderer/src/zoom/ZoomView.tsx',
      'renderer/src/zoom/use-zoom-fleet.ts',
      'renderer/src/zoom/zoom-store.ts',
      'renderer/src/console/ConsoleMachine.tsx',
      // The Join page of a room's invite link is its own chunk, asked for only on /invite.
      'renderer/src/console/ConsoleInvite.tsx',
      'renderer/src/console/console-invite.ts',
      'renderer/src/console/SelectedSandbox.tsx',
      // Other accounts' sandboxes on the canvas read the account's rooms in the canvas's own chunk.
      'renderer/src/console/console-shared-rooms.ts',
      'renderer/src/zoom/shared-sandbox.ts'
    ]) {
      expect(names, heavy).not.toContain(heavy)
    }
    // 62 since phone push (HITL phase 4): the account menu's notifications item and its controller.
    // 66 since relay nodes (2026-11-29): the node origin check, its caller pass and the node book,
    // which the relay access is built with before any machine opens.
    // 67 since sandbox sharing (S5): the allowlist reads its route patterns and sizes from shared/sandbox-share.ts, a leaf of constants.
    // 68 since TURN through a relay node (2026-11-29): its off-by-default switch is read before a knock.
    // 69 since the TURN switch is also read from the address at boot (?rtc-turn=1): the flag, a leaf.
    // 70 since the remote desktop (2026-11-30): the device picker's Escape asks whether a native
    // unlock dialog is up (modal-open.ts), a leaf every sheet's Escape reads the same way.
    // 72 since room invite links (2026-11-30): the token is taken off the address at boot, before
    // the fragment is cleared (console-invite-token.ts), its shape read from the contract
    // (shared/room-invites.ts, a leaf). The Join page itself is a lazy chunk.
    // 73 since the page replica's off-by-default switch is read from the address at boot (?replica=1,
    // path/replica-flag.ts): the flag, a leaf, as ?rtc-turn's. The replica itself is not on this load.
    // 74 since rrweb's chunk is fetched at idle (console/replica-warm.ts, QA 2026-12-01 load time): the
    // scheduler, a leaf beside the flag; the replica it fetches is a dynamic import, not on this load.
    // 75 since a pairing message offers its page (QA 2026-12-04, F2): console/PairAction.tsx, a leaf over
    // account-pair-client.ts, which this load already held.
    expect(names.length).toBeLessThan(76)
    expect(names.filter((name) => name.includes('/replica/'))).toEqual([])
    // The layout stream (the default face of a web card) is not on this load either: only its flag is, in path/replica-flag.ts.
    expect(names.filter((name) => name.includes('/layout/'))).toEqual([])
  })

  it('carries no room: the room interface is gone (owner 2026-11-30), and no room module rides the first load', () => {
    expect(names.filter((name) => /(^|\/)room\/|^shared\/rooms(-answer)?\.ts$|console-rooms/.test(name))).toEqual([])
  })

  it('pulls in React and nothing else from outside', () => {
    expect([...packages].sort()).toEqual(['react', 'react-dom/client'])
  })

  it('the wiring comes first, so the page is the console before anything else asks', () => {
    const text = readFileSync(ENTRY, 'utf8')
    const first = /^import [^\n]+$/m.exec(text)?.[0] ?? ''
    expect(first).toContain("'./console/console-wiring'")
  })

  it('the page carries no inline script: its mode and its hosts are plain meta tags', () => {
    const page = readFileSync(path.join(SRC, 'renderer', 'console.html'), 'utf8')
    expect(page).toContain('<meta name="cookrew-mode" content="console" />')
    const scripts = [...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    expect(scripts).toHaveLength(1)
    expect(scripts[0][1]).toContain('src="/src/console-main.tsx"')
    expect(scripts[0][2].trim()).toBe('')
    expect(page).not.toMatch(/\son[a-z]+=/i)
    expect(page).not.toContain('style=')
  })
})
