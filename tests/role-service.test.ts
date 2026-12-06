import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { RoleService } from '../src/main/role-service'
import { RoleStore } from '../src/main/roles'
import type { HarnessId } from '../src/shared/harness-catalog'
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

function rig(nodes: TerminalNodeData[] = [card()]) {
  const base = mkdtempSync(path.join(tmpdir(), 'role-svc-'))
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
  const svc = new RoleService({
    roles,
    terminal: (id) => nodes.find((n) => n.id === id) ?? null,
    harnessOf: (command) => (command.split(' ')[0] as HarnessId) || null,
    phaseOf: () => 'idle',
    sessionKeyOf: () => 's1',
    turnsOf: async () => [],
    send: async () => 'd1',
    deliveryFailed: () => false,
    setSessionRole: (id, role) => badges.push([id, role]),
    scrub: (t) => t,
    completer: () => null,
    sessionsRoot
  })
  return { svc, sessionsRoot, badges }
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

  it('a harness with no prompt on its line gets a pointer as its first message instead', () => {
    const { svc } = rig()
    expect(svc.launchFor(card({ command: 'alma' }))).toBeNull()
    const boot = svc.bootMessageFor(card({ command: 'alma' }))
    expect(boot).toContain('ROLE.md')
    expect(boot).not.toContain('MARKER-SVC-PROMPT')
    expect(svc.bootMessageFor(card())).toBeNull()
  })

  it('an unknown harness gets the role inline', () => {
    const { svc } = rig()
    expect(svc.bootMessageFor(card({ command: 'mystery-agent' }))).toContain('MARKER-SVC-PROMPT')
  })

  it('no role, no launch', () => {
    const { svc } = rig()
    expect(svc.launchFor(card({ role: null }))).toBeNull()
    expect(svc.launchFor(card({ role: 'Nobody' }))).toBeNull()
  })
})

describe('start-up and removal', () => {
  it('clears session badges and every given copy, keeps a recruited card\'s launch copy, drops gone cards', () => {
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
