import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { RoleService } from '../src/main/role-service'
import { RoleStore } from '../src/main/roles'
import type { HarnessId } from '../src/shared/harness-catalog'
import type { TerminalActivity } from '../src/shared/turn'
import type { SessionRole } from '../src/shared/role'
import type { TerminalNodeData } from '../src/shared/model'

const card = (patch: Partial<TerminalNodeData> = {}): TerminalNodeData => ({
  kind: 'terminal',
  id: 't-1',
  name: 'Remy',
  preset: 'Claude Code',
  command: 'claude',
  cwd: '/work/app',
  orch: false,
  role: 'QA Lead',
  position: { x: 0, y: 0 },
  size: { width: 400, height: 300 },
  ...patch
})

function rig(nodes: TerminalNodeData[] = [card()], existingRoot?: string) {
  const base = existingRoot ? path.dirname(existingRoot) : mkdtempSync(path.join(tmpdir(), 'role-svc-'))
  const roles = new RoleStore(path.join(base, 'roles'))
  roles.save({
    name: 'QA Lead',
    kind: 'coordinator',
    lane: 'test',
    summary: 'Leads QA',
    prompt: 'You lead QA in {{dir0}}. MARKER-SVC-PROMPT',
    skills: [{ name: 'qa-pass', description: 'Use when a SHA arrives', body: '1. test it' }]
  })
  const badges: [string, SessionRole | null][] = []
  const sessionsRoot = path.join(base, 'role-sessions')
  const sent: string[] = []
  const state = { phase: 'idle' as 'idle' | 'thinking', key: 's1' as string | null, failAll: false }
  const svc = new RoleService({
    roles,
    terminal: (id) => nodes.find((n) => n.id === id) ?? null,
    harnessOf: (command) => (command.split(' ')[0] as HarnessId) || null,
    phaseOf: () => state.phase,
    sessionKeyOf: () => state.key,
    turnsOf: async () => [],
    send: async (_id, message) => {
      sent.push(message)
      return 'd1'
    },
    deliveryFailed: (): boolean => state.failAll,
    setSessionRole: (id, role) => badges.push([id, role]),
    scrub: (t) => t,
    completer: () => null,
    sessionsRoot
  })
  return { svc, sessionsRoot, badges, sent, state }
}

describe('a recruited role at launch', () => {
  it('Claude: system.md holds the role and the board prompt; the line gets only paths', () => {
    const { svc, sessionsRoot } = rig()
    const launch = svc.launchFor(card(), 'BOARD PROMPT')
    expect(launch).not.toBeNull()
    if (!launch) return
    expect(launch.pluginDir).toBe(path.join(sessionsRoot, 't-1', 'launch'))
    const system = readFileSync(launch.systemFile, 'utf8')
    expect(system).toContain('You lead QA in /work/app. MARKER-SVC-PROMPT')
    expect(system).toContain('BOARD PROMPT')
    expect(launch.pointer).not.toContain('MARKER-SVC-PROMPT')
    expect(existsSync(path.join(launch.pluginDir, 'skills', 'qa-pass', 'SKILL.md'))).toBe(true)
  })

  it('a new role session carries the prompt, not a pointer: Alma and Codex are told what the role is', () => {
    const { svc, sessionsRoot } = rig()
    expect(svc.launchFor(card({ command: 'alma' }))).toBeNull()
    const alma = svc.bootMessageFor(card({ command: 'alma' }))
    expect(alma).toContain('MARKER-SVC-PROMPT')
    expect(alma).toContain('You are starting this session in this role')
    expect(alma).toContain(path.join(sessionsRoot, 't-1', 'launch', 'skills', 'qa-pass', 'SKILL.md'))
    // Kind and lane are gone (2026-12-07): no kind sentence, no lane line, the prompt itself only.
    expect(alma).not.toContain('You are a coordinator')
    expect(alma).not.toContain('Your lane:')
    expect(alma).toContain('You lead QA')

    // Codex keeps its one-line pointer on the launch line (no prompt text there), and is also told the role in its first message.
    const codex = svc.bootMessageFor(card({ command: 'codex' }))
    expect(codex).toContain('MARKER-SVC-PROMPT')
    const launch = svc.launchFor(card({ command: 'codex' }))
    expect(launch?.pointer).not.toContain('MARKER-SVC-PROMPT')
    expect(launch?.pointer).toContain('ROLE.md')
  })

  it('Claude starts with the whole role in its system file, so it gets no message; a legacy role still gets one', () => {
    const { svc } = rig()
    expect(svc.bootMessageFor(card())).toBeNull()
    const system = readFileSync(svc.launchFor(card())?.systemFile ?? '', 'utf8')
    expect(system).toContain('MARKER-SVC-PROMPT')
  })

  it('refuses an unsupported harness before installing or claiming a role', async () => {
    const unsupported = card({ command: 'mystery-agent' })
    const { svc, sessionsRoot, badges, sent } = rig([unsupported])
    expect(() => svc.bootMessageFor(unsupported)).toThrow(/cannot load a role/)
    await expect(svc.give('QA Lead', unsupported.id)).rejects.toThrow(/cannot load a role/)
    expect(existsSync(sessionsRoot)).toBe(false)
    expect(badges).toEqual([])
    expect(sent).toEqual([])
  })

  it('no role, no launch', () => {
    const { svc } = rig()
    expect(svc.launchFor(card({ role: null }))).toBeNull()
    expect(svc.launchFor(card({ role: 'Nobody' }))).toBeNull()
  })
})

describe('start-up and removal', () => {
  it('clears orphaned badges and copies, and retains a recruited card\'s launch copy', () => {
    const live = card()
    const plain = card({ id: 't-2', role: null, sessionRole: { roleId: 'x', name: 'X', kind: 'executor', givenAt: 1 } })
    const { svc, sessionsRoot, badges } = rig([live, plain])
    svc.launchFor(live)
    mkdirSync(path.join(sessionsRoot, 't-1', 'given'), { recursive: true })
    mkdirSync(path.join(sessionsRoot, 't-2', 'given'), { recursive: true })
    mkdirSync(path.join(sessionsRoot, 'gone-card'), { recursive: true })
    svc.startup([live, plain])
    expect(badges).toEqual([['t-2', null]])
    expect(existsSync(path.join(sessionsRoot, 't-1', 'launch'))).toBe(true)
    expect(existsSync(path.join(sessionsRoot, 't-1', 'given'))).toBe(false)
    expect(existsSync(path.join(sessionsRoot, 't-2'))).toBe(false)
    expect(existsSync(path.join(sessionsRoot, 'gone-card'))).toBe(false)
  })

  it('keeps a given role across daemon restart and reattach to the same session', async () => {
    const live = card({ role: null })
    const first = rig([live])
    const given = await first.svc.give('QA Lead', live.id)
    const restarted = rig([{ ...live, sessionRole: given }], first.sessionsRoot)
    restarted.svc.startup([{ ...live, sessionRole: given }])
    restarted.svc.spawned(live.id, false, 'claude')

    const file = path.join(first.sessionsRoot, live.id, 'given', 'ROLE.md')
    expect(readFileSync(file, 'utf8')).toContain('MARKER-SVC-PROMPT')
    expect(restarted.svc.giver.roleOf(live.id)).toEqual(given)
    expect(restarted.sent).toEqual([])
    restarted.svc.compacted(live.id)
    expect(restarted.sent).toEqual([expect.stringContaining(file)])
    expect(restarted.sent[0]).not.toContain('MARKER-SVC-PROMPT')
  })

  it('waits for reattach before sending a role that was queued before restart', async () => {
    const live = card({ role: null })
    const first = rig([live])
    first.state.phase = 'thinking'
    const given = await first.svc.give('QA Lead', live.id)
    const restarted = rig([live], first.sessionsRoot)
    restarted.svc.startup([live])
    restarted.svc.onActivity({ terminalId: live.id, phase: 'idle' } as TerminalActivity)
    expect(restarted.sent).toEqual([])
    restarted.svc.spawned(live.id, false, 'claude')
    restarted.svc.onActivity({ terminalId: live.id, phase: 'idle' } as TerminalActivity)
    expect(given.pending).toBe(true)
    expect(restarted.sent).toEqual([expect.stringContaining('ROLE.md')])
  })

  it('drops a restored role when the daemon starts a new session', async () => {
    const live = card({ role: null })
    const first = rig([live])
    await first.svc.give('QA Lead', live.id)
    const restarted = rig([live], first.sessionsRoot)
    restarted.svc.startup([live])
    restarted.svc.spawned(live.id, true, 'claude --session-id s2')
    expect(restarted.svc.giver.roleOf(live.id)).toBeNull()
    expect(existsSync(path.join(first.sessionsRoot, live.id))).toBe(false)
    expect(restarted.badges.at(-1)).toEqual([live.id, null])
    expect(restarted.sent).toEqual([])
  })

  it('keeps a restored role when a new process resumes the same session', async () => {
    const live = card({ role: null })
    const first = rig([live])
    const given = await first.svc.give('QA Lead', live.id)
    const restarted = rig([live], first.sessionsRoot)
    restarted.svc.startup([live])
    restarted.svc.spawned(live.id, true, 'claude --resume s1')
    expect(restarted.svc.giver.roleOf(live.id)).toEqual(given)
    expect(existsSync(path.join(first.sessionsRoot, live.id, 'given', 'ROLE.md'))).toBe(true)
    expect(restarted.sent).toEqual([])
  })

  it('drops a restored role when the reattached pane now has another session identity', async () => {
    const live = card({ role: null })
    const first = rig([live])
    await first.svc.give('QA Lead', live.id)
    const restarted = rig([live], first.sessionsRoot)
    restarted.state.key = 's2'
    restarted.svc.startup([live])
    restarted.svc.spawned(live.id, false, 'claude')
    expect(restarted.svc.giver.roleOf(live.id)).toBeNull()
    expect(existsSync(path.join(first.sessionsRoot, live.id))).toBe(false)
    expect(restarted.sent).toEqual([])
  })

  it('keeps a role given before the session was bound, adopting the session at reattach', async () => {
    const live = card({ role: null })
    const first = rig([live])
    first.state.key = null as unknown as string
    const given = await first.svc.give('QA Lead', live.id)
    const restarted = rig([live], first.sessionsRoot)
    restarted.state.key = 'bound-later'
    restarted.svc.startup([live])
    restarted.svc.spawned(live.id, false, 'codex')
    expect(restarted.svc.giver.roleOf(live.id)).toEqual(given)
    expect(existsSync(path.join(first.sessionsRoot, live.id, 'given', 'ROLE.md'))).toBe(true)
    // Adopted and recorded: a later new session under another id ends it.
    restarted.state.key = 'another'
    restarted.svc.onActivity({ terminalId: live.id, phase: 'idle' } as TerminalActivity)
    expect(restarted.svc.giver.roleOf(live.id)).toBeNull()
  })

  it('does not send the pointer again because the restart marked its dispatch interrupted', async () => {
    const live = card({ role: null })
    const first = rig([live])
    await first.svc.give('QA Lead', live.id)
    expect(first.sent).toHaveLength(1)
    const restarted = rig([live], first.sessionsRoot)
    restarted.state.failAll = true
    restarted.svc.startup([live])
    restarted.svc.spawned(live.id, false, 'claude')
    restarted.svc.onActivity({ terminalId: live.id, phase: 'idle' } as TerminalActivity)
    expect(restarted.sent).toEqual([])
    expect(restarted.svc.giver.roleOf(live.id)?.pending).toBeUndefined()
  })

  it('a removed card takes every copy with it', async () => {
    const { svc, sessionsRoot } = rig()
    svc.launchFor(card())
    await svc.give('QA Lead', 't-1')
    svc.removed('t-1')
    expect(existsSync(path.join(sessionsRoot, 't-1'))).toBe(false)
  })
})

describe('the pre-v2 save door', () => {
  it('writes a prompt-only v2 role and refuses a shell or a secret', () => {
    const { svc } = rig([card(), card({ id: 'sh', command: '' })])
    const ok = svc.saveWritten({ nodeId: 't-1', name: 'Hand Made', rolePrompt: 'Do it by hand.' })
    expect(ok.ok && ok.role.skills).toEqual([])
    expect(svc.saveWritten({ nodeId: 'sh', name: 'X', rolePrompt: 'p' }).ok).toBe(false)
    const secret = svc.saveWritten({ nodeId: 't-1', name: 'Leaky', rolePrompt: `key sk-ant-${'b'.repeat(30)}` })
    expect(secret.ok).toBe(false)
  })
})
