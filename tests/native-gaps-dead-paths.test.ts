import { readdirSync, readFileSync } from 'node:fs'
import { sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Two rows of native/FEATURE-GAPS.md (A1, A2) are channels the Electron
 * renderer no longer reaches, so the MyGo app draws nothing for them:
 *
 *   A1  grant:export / grant:unexport are called only through AgentRow's
 *       onExport / onUnexport, and AgentRow retired that toggle (owner ruling
 *       2026-08-26); grant:list is read, but its roster only feeds the
 *       retired exportState, which AgentRow never draws.
 *   A2  serving:callers is opened only by CardCallerAvatars, inside
 *       TerminalNode, and App.tsx declares nodeTypes without handing them to
 *       any ReactFlow: it mounts <Canvas /> alone.
 *
 * If either path comes back, these fail. That is the cue to port it to
 * native/ (P7's lane in FEATURE-GAPS.md).
 */
const src = (p: string): string => readFileSync(new URL(`../src/renderer/src/${p}`, import.meta.url), 'utf8')

/** The component's code with its comments stripped, so a retirement note does not count as a use. */
const code = (p: string): string => src(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

describe('FEATURE-GAPS A1: the roster export toggle stays retired', () => {
  it('AgentRow takes the export props but never draws or calls them', () => {
    const row = code('AgentRow.tsx')
    for (const name of ['exportState', 'exportBusy', 'exportError', 'onExport', 'onUnexport', 'onOpenGrants']) {
      // Once destructured, once typed: nothing else.
      expect(row.match(new RegExp(`\\b${name}\\b`, 'g'))?.length, name).toBe(2)
    }
  })
})

describe('FEATURE-GAPS A2: the served callers are read by no drawn card', () => {
  it('App declares nodeTypes but passes them to nothing', () => {
    expect(code('App.tsx').match(/\bnodeTypes\b/g)?.length).toBe(1)
  })

  it('only TerminalNode mounts the callers, and only the callers store subscribes', () => {
    const root = fileURLToPath(new URL('../src/renderer/src/', import.meta.url))
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
      // Windows names them with backslashes (dev CI 2026-12-03); the expectations below use '/'.
      .map((f) => f.split(sep).join('/'))
    const users = (pattern: RegExp): string[] =>
      files.filter((f) => pattern.test(code(f))).sort()
    expect(users(/from '\.{1,2}\/(nodes\/)?CallerAvatars'/)).toEqual(['nodes/TerminalNode.tsx'])
    expect(users(/from '\.{1,2}\/(\.\.\/)?served-callers-store'/)).toEqual(['nodes/CallerAvatars.tsx'])
    expect(users(/\bservingCallers\b|\bonServingCallers\b/)).toEqual(['api.ts', 'served-callers-store.ts'])
  })
})
