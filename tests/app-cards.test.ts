import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { AppCardSeeds, appUrl, ensureAppCards } from '../src/main/app-cards'
import type { BrowserNodeData, CanvasNode } from '../src/shared/model'

/**
 * SWARM AND FIVE, PINNED BY DEFAULT (owner 12-07). Each workspace gets both as
 * pinned browser cards beside its TODO sheet once; they follow the host to its
 * new port on every start; a card the owner closed is not brought back.
 */
const SHEET = 'http://127.0.0.1:5411/d/crew'
const card = (over: Partial<BrowserNodeData>): BrowserNodeData => ({
  kind: 'browser', id: 'x', name: 'Card', url: 'https://example.com/', tabs: [], activeTabId: '', position: { x: 0, y: 0 }, size: { width: 1, height: 1 }, ...over
} as BrowserNodeData)

describe('the app cards', () => {
  it('sit beside the sheet: /d/<doc> → /s/<doc> and /g/<doc>, on loopback only', () => {
    expect(appUrl(SHEET, '/s/')).toBe('http://127.0.0.1:5411/s/crew')
    expect(appUrl(SHEET, '/g/')).toBe('http://127.0.0.1:5411/g/crew')
    expect(appUrl('https://note.cookrew.dev/d/crew', '/s/')).toBeNull()
  })

  it('are added pinned the first time, Swarm first', () => {
    const made: BrowserNodeData[] = []
    const added = ensureAppCards({ nodes: [], sheetUrl: SHEET, seeded: false, add: (n) => (made.push(n), n), refresh: vi.fn() })
    expect(added).toEqual(['Swarm', 'Five'])
    expect(made.map((n) => [n.name, n.url, n.pinned])).toEqual([
      ['Swarm', 'http://127.0.0.1:5411/s/crew', true],
      ['Five', 'http://127.0.0.1:5411/g/crew', true]
    ])
    expect(made[0].tabs?.[0]).toMatchObject({ url: 'http://127.0.0.1:5411/s/crew', title: 'Swarm' })
  })

  it('follow the host to its new port, and are never added twice', () => {
    const add = vi.fn((n: BrowserNodeData) => n as CanvasNode)
    const patches: Record<string, Partial<BrowserNodeData>> = {}
    const nodes = [card({ id: 's', name: 'Swarm', url: 'http://127.0.0.1:6000/s/crew' }), card({ id: 'f', name: 'Five', url: 'http://127.0.0.1:6000/g/crew/agents.txt' })]
    expect(ensureAppCards({ nodes, sheetUrl: SHEET, seeded: false, add, refresh: (id, p) => void (patches[id] = p) })).toEqual([])
    expect(add).not.toHaveBeenCalled()
    expect(patches).toEqual({ s: { url: 'http://127.0.0.1:5411/s/crew' }, f: { url: 'http://127.0.0.1:5411/g/crew/agents.txt' } })
  })

  it('stay closed once the owner closed them', () => {
    const add = vi.fn((n: BrowserNodeData) => n as CanvasNode)
    expect(ensureAppCards({ nodes: [], sheetUrl: SHEET, seeded: true, add, refresh: vi.fn() })).toEqual([])
    expect(add).not.toHaveBeenCalled()
  })

  it('remember which workspaces had theirs, across restarts', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'app-cards-'))
    try {
      const file = path.join(dir, 'app-cards.json')
      const seeds = new AppCardSeeds(file)
      expect(seeds.has('w1')).toBe(false)
      seeds.add('w1')
      expect(new AppCardSeeds(file).has('w1')).toBe(true)
      expect(new AppCardSeeds(path.join(dir, 'missing.json')).has('w1')).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
