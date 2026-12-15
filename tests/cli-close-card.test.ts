import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { cmdBrowser, cmdClose } from '../src/main/socket-server'
import type { SocketServerDeps } from '../src/main/socket-server'
import { WorkspaceStore } from '../src/main/store'
import { bareBrowserHint } from '../src/main/bare-card'
import type { BrowserNodeData, CliRequest, TerminalNodeData } from '../src/shared/model'

/**
 * A CARD CAN BE CLOSED FROM THE COMMAND LINE (owner 2026-12-15: an agent made a
 * browser card it could only navigate to about:blank, and asked the owner to close
 * it by hand). `cookrew close "Card"` closes a card that is not an agent, as its ×
 * does; `cookrew browser close "Card"` is the same for a browser card only. An agent
 * is never closed this way: `cookrew dismiss` ends its process first.
 */

function terminal(id: string, name: string): TerminalNodeData {
  return {
    kind: 'terminal', id, name, preset: 'Claude Code', command: 'claude', cwd: '/tmp',
    orch: false, role: null, position: { x: 10, y: 20 }, size: { width: 640, height: 420 }
  }
}

function browser(id: string, name: string): BrowserNodeData {
  return { kind: 'browser', id, name, url: 'about:blank', position: { x: 0, y: 0 }, size: { width: 400, height: 300 } } as BrowserNodeData
}

function request(cmd: string, args: string[], terminalId = 'atlas'): CliRequest {
  return { id: 'r1', cmd, args, flags: {}, terminalId } as CliRequest
}

function setup(served = false): { store: WorkspaceStore; deps: SocketServerDeps; closeCard: ReturnType<typeof vi.fn> } {
  const store = new WorkspaceStore(path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-close-')), 'data'))
  store.addNode(terminal('atlas', 'Atlas'))
  store.addNode(terminal('vega', 'Vega'))
  store.addNode(browser('b1', 'Proof'))
  store.addNode(browser('b2', 'Elsewhere'))
  store.connect('atlas', 'b1')
  const closeCard = vi.fn(async (id: string) => {
    store.removeNodeAcross(id)
    return { ok: true as const }
  })
  const deps = { store, listWorkspaces: () => store.list(), isServed: () => served, closeCard } as unknown as SocketServerDeps
  return { store, deps, closeCard }
}

describe('cookrew close', () => {
  it('closes a card wired to the caller, through the app’s own close', async () => {
    const { store, deps, closeCard } = setup()
    await expect(cmdClose(request('close', ['Proof']), deps)).resolves.toBe('Closed "Proof"')
    expect(closeCard).toHaveBeenCalledWith('b1', 'agent')
    expect(store.node('b1')).toBeUndefined()
  })

  it('finds a card in the caller’s workspace by name, any case', async () => {
    const { store, deps } = setup()
    await expect(cmdClose(request('close', ['elsewhere']), deps)).resolves.toBe('Closed "Elsewhere"')
    expect(store.node('b2')).toBeUndefined()
  })

  it('never closes an agent, nor the caller itself', async () => {
    const { store, deps, closeCard } = setup()
    await expect(cmdClose(request('close', ['Vega']), deps)).rejects.toThrow(/cookrew dismiss "Vega"/)
    await expect(cmdClose(request('close', ['Atlas']), deps)).rejects.toThrow(/cannot close itself/)
    expect(closeCard).not.toHaveBeenCalled()
    expect(store.node('vega')).toBeDefined()
  })

  it('says what it could not find, and how it is used', async () => {
    const { deps } = setup()
    await expect(cmdClose(request('close', ['Nope']), deps)).rejects.toThrow('No card named "Nope" in your workspace.')
    await expect(cmdClose(request('close', []), deps)).rejects.toThrow('Usage: cookrew close "Card"')
  })

  it('lets a served caller close only what is wired to it', async () => {
    const { store, deps } = setup(true)
    await expect(cmdClose(request('close', ['Elsewhere']), deps)).rejects.toThrow('wired to you')
    expect(store.node('b2')).toBeDefined()
    await expect(cmdClose(request('close', ['Proof']), deps)).resolves.toBe('Closed "Proof"')
  })

  it('reports a card that did not close', async () => {
    const { deps } = setup()
    ;(deps as unknown as { closeCard: unknown }).closeCard = async () => ({ ok: false, error: 'still busy' })
    await expect(cmdClose(request('close', ['Proof']), deps)).rejects.toThrow('"Proof" did not close: still busy')
  })
})

describe('cookrew browser close', () => {
  it('closes a browser card', async () => {
    const { store, deps } = setup()
    await expect(cmdBrowser(request('browser', ['close', 'Proof']), deps)).resolves.toBe('Closed "Proof"')
    expect(store.node('b1')).toBeUndefined()
  })

  it('is a browser verb, not a bare card name', () => {
    expect(bareBrowserHint(['close'])).toBeNull()
  })
})
