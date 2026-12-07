// THE APPS, PINNED (owner 2026-12-07: 「这两个应用默认都pin到agents view的pinned
// artifacts」). Beside a workspace's TODO sheet (todo-board.ts), the local Note
// host serves Swarm (/s/<doc>) and Five (/g/<doc>). Each workspace gets both as
// pinned browser cards, so the Agents view shows them with the sheet, and every
// agent of the workspace can play through them.
//
// Once per workspace: a card the owner closes or unpins stays that way. The
// workspaces already given their cards are kept in a small file beside the
// daemon's other state. On every start the cards follow the host to its new
// loopback port, as the sheet's card does.

import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { BrowserNodeData, BrowserTab, CanvasNode } from '../shared/model'
import { repointLocalCards } from './todo-board'

export const APP_CARDS = [
  { name: 'Swarm', prefix: '/s/', size: { width: 760, height: 820 } },
  { name: 'Five', prefix: '/g/', size: { width: 620, height: 780 } }
] as const

/** An app's page beside a workspace's sheet: http://127.0.0.1:<port>/d/<doc> → …/s/<doc>; null for any other address. */
export function appUrl(sheetUrl: string, prefix: string): string | null {
  const m = /^(http:\/\/(?:127\.0\.0\.1|\[::1\]):\d+)\/d\/([a-z0-9][a-z0-9-]{0,63})$/.exec(sheetUrl)
  return m ? `${m[1]}${prefix}${m[2]}` : null
}

/** Whether a card shows `url`'s page (any port, any path below it), in its address or any tab. */
function shows(node: CanvasNode, url: string): boolean {
  if (node.kind !== 'browser') return false
  const page = new URL(url).pathname
  const on = (value: string): boolean => {
    try {
      const at = new URL(value).pathname
      return at === page || at.startsWith(`${page}/`)
    } catch {
      return false
    }
  }
  return on(node.url) || (node.tabs ?? []).some((tab) => on(tab.url))
}

/**
 * Moves a workspace's app cards to the sheet's port and, the first time only
 * (`seeded` false), adds the missing ones, pinned. Returns the names added.
 */
export function ensureAppCards(options: {
  nodes: readonly CanvasNode[]
  sheetUrl: string
  seeded: boolean
  add: (node: BrowserNodeData) => CanvasNode
  refresh: (id: string, patch: Partial<BrowserNodeData>) => void
}): string[] {
  const added: string[] = []
  for (const app of APP_CARDS) {
    const url = appUrl(options.sheetUrl, app.prefix)
    if (url === null) continue
    repointLocalCards(options.nodes, url, options.refresh)
    if (options.seeded || options.nodes.some((node) => shows(node, url))) continue
    const tab: BrowserTab = { id: randomUUID(), url, title: app.name }
    const made = options.add({
      kind: 'browser', id: randomUUID(), name: app.name, url, tabs: [tab], activeTabId: tab.id,
      pinned: true, position: { x: 0, y: 0 }, size: { ...app.size }
    })
    added.push(made.name)
  }
  return added
}

/** The workspaces already given their app cards, in one JSON file. A file that cannot be read counts as none. */
export class AppCardSeeds {
  private readonly ids: Set<string>
  constructor(private readonly file: string) {
    let ids: string[] = []
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as { seeded?: unknown }
      if (Array.isArray(raw.seeded)) ids = raw.seeded.filter((id): id is string => typeof id === 'string')
    } catch { /* No file yet. */ }
    this.ids = new Set(ids)
  }

  has(workspaceId: string): boolean {
    return this.ids.has(workspaceId)
  }

  add(workspaceId: string): void {
    if (this.ids.has(workspaceId)) return
    this.ids.add(workspaceId)
    mkdirSync(path.dirname(this.file), { recursive: true })
    writeFileSync(`${this.file}.tmp`, JSON.stringify({ seeded: [...this.ids] }), { mode: 0o600 })
    renameSync(`${this.file}.tmp`, this.file)
  }
}
