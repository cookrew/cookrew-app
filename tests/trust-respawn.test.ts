import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { HeldPrompts, heldForTrust, spawnAfterTrust, type AfterTrust } from '../src/main/trust-respawn'

/**
 * A CARD HELD FOR ITS FOLDER STARTS ONCE THE FOLDER IS TRUSTED (2026-11-29, a
 * sandbox: trusted, then never spawned; agent:recover answered spawned:false).
 */

const HELD: AfterTrust = { outcome: 'trusted', failure: null, live: false, closing: false, resident: true }

describe('spawnAfterTrust', () => {
  it('starts a card with no pane once its folder is trusted and nothing else blocks it', () => {
    expect(spawnAfterTrust(HELD)).toBe(true)
    expect(spawnAfterTrust({ ...HELD, outcome: 'already-trusted' })).toBe(true)
  })

  it('leaves it be when the trust did not take, another block stands, it runs, it is closing, or its workspace is asleep', () => {
    expect(spawnAfterTrust({ ...HELD, outcome: 'failed' })).toBe(false)
    expect(spawnAfterTrust({ ...HELD, outcome: 'skipped-unreadable' })).toBe(false)
    expect(spawnAfterTrust({ ...HELD, failure: { kind: 'folder-missing', why: 'gone', fix: 'put it back', blocked: true, exitCode: null, lastLines: [], at: 1 } })).toBe(false)
    expect(spawnAfterTrust({ ...HELD, live: true })).toBe(false)
    expect(spawnAfterTrust({ ...HELD, closing: true })).toBe(false)
    expect(spawnAfterTrust({ ...HELD, resident: false })).toBe(false)
  })
})

describe('HeldPrompts', () => {
  it('keeps one card’s first prompt until it is taken, once', () => {
    const held = new HeldPrompts()
    held.hold('c1', 'Say hello')
    held.hold('c2', '   ')
    expect(held.has('c2')).toBe(false)
    expect(held.take('c1')).toBe('Say hello')
    expect(held.take('c1')).toBeNull()
    held.hold('c3', 'x')
    held.drop('c3')
    expect(held.take('c3')).toBeNull()
  })

  it('holds for the folder question alone', () => {
    expect(heldForTrust({ kind: 'folder-untrusted' })).toBe(true)
    expect(heldForTrust({ kind: 'command-missing' })).toBe(false)
    expect(heldForTrust(null)).toBe(false)
  })
})

// index.ts is too big to boot in a unit: these pin that the decision above is what it uses.
describe('wired into index.ts', () => {
  const index = readFileSync(path.join(__dirname, '../src/main/index.ts'), 'utf8')
  const trust = index.slice(index.indexOf('function trustCardFolder('), index.indexOf('function trustChosenWorkspaceFolder('))

  it('the card’s trust spawns it, and the spawn hands it its held prompt', () => {
    expect(trust).toContain('if (spawnAfterTrust(after)) spawnTracked(')
    expect(trust).not.toContain('deliverHeldPrompt(id)')
  })

  // Review L7: one place, whichever way the card came to start (recover, a folder's trust, the sweep).
  it('every spawn that gives a card its pane drains its held prompt, in one place', () => {
    const spawn = index.slice(index.indexOf('function spawnTracked('), index.indexOf('type SpawnSubject = Parameters<typeof spawnTracked>'))
    expect(spawn).toContain('deliverHeldPrompt(t.id)')
    expect(index.match(/deliverHeldPrompt\(/g)).toHaveLength(2)
  })

  it('a new card stopped by its folder keeps its first prompt, and loses it with the card', () => {
    const create = index.slice(index.indexOf('function createTerminal('), index.indexOf('// ---- team fork / save + roles'))
    expect(create).toContain('heldPrompts.hold(added.id, boot)')
    expect(index).toContain('heldPrompts.drop(id)')
  })
})
