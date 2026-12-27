// A STATE FILE IS SAVED WHOLE (main/atomic-file.ts · writeStateFile): beside and moved in, so a save cut short
// leaves the last whole one. The workspaces' registry, a workspace, the agents and the snapshots are saved so.
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AgentRegistry } from '../src/main/agent-registry'
import { writeStateFile } from '../src/main/atomic-file'
import { WorkspaceStore } from '../src/main/store'
import type { TerminalNodeData } from '../src/shared/model'

const terminal = (name: string): TerminalNodeData => ({
  kind: 'terminal', id: `id-${name.toLowerCase()}`, name, preset: 'Claude Code', command: 'claude', cwd: '/work/alpha', orch: false, role: null,
  position: { x: 0, y: 0 }, size: { width: 400, height: 300 }
})

let box: string
beforeEach(() => {
  box = mkdtempSync(path.join(tmpdir(), 'state-file-'))
})
afterEach(() => rmSync(box, { recursive: true, force: true }))

const refusal = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code })
/** A disk that fills in the middle of a write: part of it lands, then the write fails. */
const fullDisk = (at: string, text: string): void => {
  writeFileSync(at, text.slice(0, Math.floor(text.length / 2)))
  throw refusal('ENOSPC')
}

describe('a state file', () => {
  it('is the last whole save when a write is cut short, with nothing left beside it', () => {
    const file = path.join(box, 'registry.json')
    writeStateFile(file, '{"workspaces":["a","b"]}')
    expect(() => writeStateFile(file, '{"workspaces":["a","b","c"]}', { write: fullDisk })).toThrow('ENOSPC')
    expect(readFileSync(file, 'utf8')).toBe('{"workspaces":["a","b"]}')
    expect(readdirSync(box)).toEqual(['registry.json'])
  })

  it('is written in place where it cannot be moved over because somebody holds it open', () => {
    const file = path.join(box, 'registry.json')
    writeStateFile(file, 'old')
    for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
      writeStateFile(file, `new after ${code}`, { rename: () => { throw refusal(code) } })
      expect(readFileSync(file, 'utf8')).toBe(`new after ${code}`)
    }
    expect(readdirSync(box)).toEqual(['registry.json'])
  })

  it('is left alone, and the failure thrown, when the move fails for any other reason', () => {
    const file = path.join(box, 'registry.json')
    writeStateFile(file, 'old')
    expect(() => writeStateFile(file, 'new', { rename: () => { throw refusal('EIO') } })).toThrow('EIO')
    expect(readFileSync(file, 'utf8')).toBe('old')
    expect(readdirSync(box)).toEqual(['registry.json'])
  })
})

// A file moved in is another file: its number changes. One written in place keeps it.
describe.skipIf(process.platform === 'win32')('what is saved whole', () => {
  const number = (file: string): number => statSync(file).ino

  it('the workspaces\' registry and a workspace\'s state', () => {
    const store = new WorkspaceStore(box)
    const registry = path.join(box, 'registry.json')
    const state = path.join(box, 'workspaces', store.focusedId, 'workspace.json')
    store.createWorkspace('Alpha', box)
    store.addNode(terminal('One'))
    store.flush()
    const [registryWas, stateWas] = [number(registry), number(state)]
    store.createWorkspace('Beta', box)
    store.addNode(terminal('Two'))
    store.flush()
    expect(number(registry)).not.toBe(registryWas)
    expect(number(state)).not.toBe(stateWas)
    expect(JSON.parse(readFileSync(state, 'utf8')).nodes.map((node: { name: string }) => node.name)).toEqual(expect.arrayContaining(['One', 'Two']))
    const beside = (dir: string): string[] => readdirSync(dir).filter((name) => name.endsWith('.tmp'))
    expect([...beside(box), ...beside(path.dirname(state))]).toEqual([])
  })

  it('the agents', () => {
    const file = path.join(box, 'agents.json')
    const agents = new AgentRegistry(file)
    agents.upsert({ id: 't1', name: 'One', command: 'claude', workspaceId: 'w1' } as Parameters<AgentRegistry['upsert']>[0])
    const was = number(file)
    agents.upsert({ id: 't2', name: 'Two', command: 'claude', workspaceId: 'w1' } as Parameters<AgentRegistry['upsert']>[0])
    expect(number(file)).not.toBe(was)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toHaveLength(2)
  })
})
