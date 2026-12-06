import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { RoleGiver, resumesSession } from '../src/main/role-give'
import { installRoleSession, removeRoleSession } from '../src/main/role-session'
import type { SavedRole, SessionRole } from '../src/shared/role'
import type { TerminalActivity, TurnPhase } from '../src/shared/turn'

const role = (name: string, prompt = `Be ${name}. MARKER-${name}`): SavedRole => ({
  schema: 'cookrew.role/2',
  id: name.toLowerCase(),
  name,
  kind: 'executor',
  summary: '',
  prompt,
  skills: [{ name: 'step', description: 'Use when stepping' }],
  savedAt: 1,
  dir: '/lib'
})

function rig(opts: { phase?: TurnPhase; readsFiles?: boolean; sessionKey?: string | null; refuse?: boolean } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'give-'))
  const state = { phase: opts.phase ?? 'idle', sessionKey: opts.sessionKey === undefined ? 'sess-A' : opts.sessionKey, refuse: opts.refuse ?? false, failed: new Set<string>() }
  const sent: string[] = []
  const badges: (SessionRole | null)[] = []
  const giver = new RoleGiver({
    cardOf: (id) => (id === 'shell' ? { cwd: '/w', agent: false } : id === 't1' ? { cwd: '/w', agent: true } : null),
    phaseOf: () => state.phase as TurnPhase,
    sessionKeyOf: () => state.sessionKey,
    skillsOf: (r) => r.skills.map((s) => ({ ...s, body: `${r.name} skill body` })),
    install: (r, skills, card) => installRoleSession(r, skills, card, 'given', root),
    uninstall: (id) => removeRoleSession(id, 'given', root),
    readsFiles: () => opts.readsFiles ?? true,
    send: async (_id, text) => {
      if (state.refuse) return null
      sent.push(text)
      return `d${sent.length}`
    },
    deliveryFailed: (id) => state.failed.has(id),
    publish: (_id, r) => badges.push(r),
    now: () => 42
  })
  const activity = (phase: TurnPhase, prompt: string | null = null): void => {
    state.phase = phase
    giver.onActivity({ terminalId: 't1', phase, prompt } as TerminalActivity)
  }
  const copy = path.join(root, 't1', 'given')
  return { giver, state, sent, badges, activity, copy }
}

describe('giving a role to a running session', () => {
  it('points a free agent at ROLE.md at once, never sending the role text', async () => {
    const r = rig()
    const given = await r.giver.give(role('QA'), 't1')
    expect(given.pending).toBeUndefined()
    expect(r.sent).toHaveLength(1)
    expect(r.sent[0]).toContain(path.join(r.copy, 'ROLE.md'))
    expect(r.sent[0]).not.toContain('MARKER-QA')
    expect(r.badges.map((b) => b?.pending ?? false)).toEqual([true, false])
  })

  it('waits for a busy agent\'s turn to end', async () => {
    const r = rig({ phase: 'thinking' })
    const given = await r.giver.give(role('QA'), 't1')
    expect(given.pending).toBe(true)
    expect(r.sent).toEqual([])
    r.activity('waiting')
    expect(r.sent).toEqual([])
    r.activity('replied')
    await Promise.resolve()
    expect(r.sent).toHaveLength(1)
    expect(r.giver.roleOf('t1')?.pending).toBeUndefined()
  })

  it('stays queued when the send is refused, and goes at the next turn end', async () => {
    const r = rig({ refuse: true })
    await r.giver.give(role('QA'), 't1')
    expect(r.giver.roleOf('t1')?.pending).toBe(true)
    r.state.refuse = false
    r.activity('thinking')
    r.activity('idle')
    await Promise.resolve()
    expect(r.sent).toHaveLength(1)
  })

  it('goes in again after a /compact', async () => {
    const r = rig()
    await r.giver.give(role('QA'), 't1')
    r.activity('thinking', '/compact keep the plan')
    r.activity('idle')
    await Promise.resolve()
    expect(r.sent).toHaveLength(2)
    expect(r.sent[1]).toContain('compacted')
  })

  it('goes in again after a proven Claude rotation, and follows the new session id', async () => {
    const r = rig()
    await r.giver.give(role('QA'), 't1')
    r.state.sessionKey = 'sess-B'
    r.giver.compacted('t1')
    await Promise.resolve()
    expect(r.sent).toHaveLength(2)
    r.activity('idle')
    expect(r.giver.roleOf('t1')?.name).toBe('QA')
  })

  it('REPLACES the first role: the old copy goes and the agent is told which', async () => {
    const r = rig()
    await r.giver.give(role('QA'), 't1')
    await r.giver.give(role('Release'), 't1')
    expect(r.sent[1]).toContain('It replaces the role "QA"')
    expect(r.giver.roleOf('t1')?.name).toBe('Release')
    expect(existsSync(path.join(r.copy, 'skills', 'step', 'SKILL.md'))).toBe(true)
    const { readFileSync } = await import('node:fs')
    expect(readFileSync(path.join(r.copy, 'ROLE.md'), 'utf8')).toContain('MARKER-Release')
    expect(readFileSync(path.join(r.copy, 'ROLE.md'), 'utf8')).not.toContain('MARKER-QA')
  })

  it('a role replaced before it was ever sent is not named', async () => {
    const r = rig({ phase: 'thinking' })
    await r.giver.give(role('QA'), 't1')
    await r.giver.give(role('Release'), 't1')
    r.activity('idle')
    await Promise.resolve()
    expect(r.sent).toHaveLength(1)
    expect(r.sent[0]).not.toContain('replaces')
  })

  it('rejects a harness that cannot receive a role by file before publishing', async () => {
    const r = rig({ readsFiles: false })
    await expect(r.giver.give(role('QA'), 't1')).rejects.toThrow(/cannot load a role/)
    expect(r.sent).toEqual([])
    expect(r.badges).toEqual([])
    expect(existsSync(r.copy)).toBe(false)
  })

  it('refuses a plain shell and an unknown card', async () => {
    const r = rig()
    await expect(r.giver.give(role('QA'), 'shell')).rejects.toThrow(/plain shell/)
    await expect(r.giver.give(role('QA'), 'nope')).rejects.toThrow(/not an agent/)
  })
})

describe('an accepted message that did not go in', () => {
  it('is owed again, and the badge waits again', async () => {
    const r = rig()
    await r.giver.give(role('QA'), 't1')
    expect(r.giver.roleOf('t1')?.pending).toBeUndefined()
    r.state.failed.add('d1')
    r.activity('idle')
    await Promise.resolve()
    expect(r.sent).toHaveLength(2)
    expect(r.badges.some((b) => b?.pending === true && r.badges.indexOf(b) > 1)).toBe(true)
  })
})

describe('the role belongs to the session, not the process', () => {
  it('a Codex resume names the session by the UUID in its rollout path', () => {
    const key = '/Users/me/.codex/sessions/2026/12/06/rollout-2026-12-06T10-00-00-0199aa11-2b2c-7d3d-8e4e-5f5f6a6a7b7b.jsonl'
    expect(resumesSession('codex resume 0199aa11-2b2c-7d3d-8e4e-5f5f6a6a7b7b', key)).toBe(true)
    expect(resumesSession('codex', key)).toBe(false)
    expect(resumesSession('claude --resume sess-A', 'sess-A')).toBe(true)
  })

  it('KEEPS the role and its copy across a --resume of the same session', async () => {
    const r = rig()
    await r.giver.give(role('QA'), 't1')
    r.giver.spawned('t1', true, 'claude --resume sess-A --permission-mode auto')
    expect(r.giver.roleOf('t1')?.name).toBe('QA')
    expect(existsSync(r.copy)).toBe(true)
  })

  it('KEEPS it across a reattach (no new process)', async () => {
    const r = rig()
    await r.giver.give(role('QA'), 't1')
    r.giver.spawned('t1', false, 'claude')
    expect(r.giver.roleOf('t1')).not.toBeNull()
  })

  it('ENDS it, and removes the copy, when a new process starts a new session', async () => {
    const r = rig()
    await r.giver.give(role('QA'), 't1')
    r.giver.spawned('t1', true, 'claude --permission-mode auto')
    expect(r.giver.roleOf('t1')).toBeNull()
    expect(existsSync(r.copy)).toBe(false)
    expect(r.badges.at(-1)).toBeNull()
  })

  it('ENDS it when the card moves to another session id without a compaction (/clear)', async () => {
    const r = rig()
    await r.giver.give(role('QA'), 't1')
    r.state.sessionKey = 'sess-C'
    r.activity('idle')
    expect(r.giver.roleOf('t1')).toBeNull()
    expect(existsSync(r.copy)).toBe(false)
  })

  it('adopts the session id first seen when it was not known at give time', async () => {
    const r = rig({ sessionKey: null })
    await r.giver.give(role('QA'), 't1')
    r.state.sessionKey = 'sess-new'
    r.activity('idle')
    expect(r.giver.roleOf('t1')).not.toBeNull()
    r.giver.spawned('t1', true, 'claude --resume sess-new')
    expect(r.giver.roleOf('t1')).not.toBeNull()
  })

  it('ends it when the card is closed', async () => {
    const r = rig()
    await r.giver.give(role('QA'), 't1')
    r.giver.sessionEnded('t1')
    expect(existsSync(r.copy)).toBe(false)
  })
})
