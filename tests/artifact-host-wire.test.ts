import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createArtifactBook } from '../src/main/artifact-book'
import { createArtifactHost } from '../src/main/artifact-host'
import { WorkspaceStore } from '../src/main/store'
import type { TerminalNodeData } from '../src/shared/model'

// An artifact is its agent's in the chat page only while a line joins them. The line was made only
// when the agent's workspace was the one in front, so a publish while the owner looked elsewhere
// left a card that belonged to nobody (owner 12-24).

function world() {
  const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-artifact-wire-'))
  const store = new WorkspaceStore(path.join(dir, 'data'))
  const other = store.createWorkspace('Other', '/tmp').id
  const me: TerminalNodeData = {
    kind: 'terminal', id: 't1', name: 'Host', preset: 'Claude Code', command: 'claude', cwd: '/tmp',
    orch: false, role: null, position: { x: 10, y: 20 }, size: { width: 640, height: 420 }
  }
  store.addNodeToWorkspace(other, me)
  const book = createArtifactBook({ dir: path.join(dir, 'artifacts'), fileStore: path.join(dir, 'files') })
  const host = createArtifactHost({ store, book, withCreator: (node) => node, person: () => 'owner', machine: () => 'Mac', harnessOf: () => 'claude' })
  const lines = (card: string) => store.workspaceState(other).connections.filter((c) => (c.a === me.id && c.b === card) || (c.b === me.id && c.a === card))
  return { store, host, me, other, lines }
}

describe('a published artifact is wired to its agent', () => {
  it('on a canvas that is not the one in front', async () => {
    const { store, host, me, other, lines } = world()
    expect(store.focusedId).not.toBe(other)
    const made = await host.run({ me, actor: null, tool: 'artifact_publish', input: { title: 'Table', content: '<p>one</p>' } })
    expect(made.isError).toBe(false)
    expect(lines(made.result.card_id as string)).toHaveLength(1)
  })

  it('once, however many versions follow', async () => {
    const { host, me, lines } = world()
    const made = await host.run({ me, actor: null, tool: 'artifact_publish', input: { title: 'Table', content: '<p>one</p>' } })
    const next = await host.run({ me, actor: null, tool: 'artifact_publish', input: { artifact_id: made.result.artifact_id, content: '<p>two</p>' } })
    expect(next.isError).toBe(false)
    expect(next.result.card_id).toBe(made.result.card_id)
    expect(lines(made.result.card_id as string)).toHaveLength(1)
  })

  // A phone could not always fetch a ticket's bytes to learn its table: the card carries it (owner 12-26).
  it('carries the table a ticket names, and drops it when the next version names none', async () => {
    const { store, host, me, other } = world()
    const table = `https://cookrew.dev/app/table#0a1b2c3d-1111-4222-8333-444455556666/${'ab'.repeat(32)}`
    const ticket = `<!doctype html><meta charset="utf-8"><title>Dice</title><meta name="cookrew-opens" content="${table}"><p>ticket</p>`
    const made = await host.run({ me, actor: null, tool: 'artifact_publish', input: { title: 'Dice', content: ticket } })
    expect(made.isError).toBe(false)
    const card = () => store.workspaceState(other).nodes.find((n) => n.id === made.result.card_id) as { artifact?: { opens?: string } }
    expect(card().artifact?.opens).toBe(table)
    const next = await host.run({ me, actor: null, tool: 'artifact_publish', input: { artifact_id: made.result.artifact_id, content: '<!doctype html><p>the game is over</p>' } })
    expect(next.isError).toBe(false)
    expect(card().artifact?.opens).toBeUndefined()
  })
})
