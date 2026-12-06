import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { RoleStore } from '../src/main/roles'

function makeStore(scrubValues?: (t: string) => string): { store: RoleStore; dir: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-roles-'))
  return { store: new RoleStore(dir, { scrubValues, now: () => 1000 }), dir }
}

const draft = {
  name: 'Release Check',
  kind: 'coordinator',
  lane: 'release',
  summary: 'Checks every release',
  prompt: 'You check releases.',
  skills: [
    { name: 'gate', description: 'Use when a build is ready', body: '1. npm run gate' },
    { name: 'verify', description: 'Use after install', body: '1. publish verify' }
  ],
  source: { agent: 'Version Man', preset: 'Claude Code', turns: { from: 1, to: 9 }, distilledAt: 5 }
}

describe('RoleStore v2', () => {
  it('writes a role folder that is also a Claude plugin', () => {
    const { store, dir } = makeStore()
    const saved = store.save(draft)
    expect(saved.ok).toBe(true)
    if (!saved.ok) return
    const root = path.join(dir, 'release-check')
    expect(saved.role.dir).toBe(root)
    expect(JSON.parse(readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8')).name).toBe('release-check')
    expect(readFileSync(path.join(root, 'skills', 'gate', 'SKILL.md'), 'utf8')).toContain('name: gate')
    expect(readFileSync(path.join(root, 'prompt.md'), 'utf8')).toBe('You check releases.\n')
    // role.json holds the index only; the bodies live in SKILL.md.
    expect(readFileSync(path.join(root, 'role.json'), 'utf8')).not.toContain('npm run gate')
  })

  it('lists and shows a role with its prompt AND its skills', () => {
    const { store } = makeStore()
    store.save(draft)
    const [role] = store.list()
    expect(role.name).toBe('Release Check')
    expect(role.prompt).toBe('You check releases.')
    expect(role.skills.map((s) => s.name)).toEqual(['gate', 'verify'])
    expect(store.skillsOf(role).map((s) => s.body)).toEqual(['1. npm run gate', '1. publish verify'])
    expect(store.get('release check')?.id).toBe('release-check')
    expect(store.draftOf(role).skills[1].body).toBe('1. publish verify')
  })

  it('gives a Chinese role its own folder', () => {
    const { store } = makeStore()
    expect(store.save({ ...draft, name: '版本经理' }).ok).toBe(true)
    expect(store.save({ ...draft, name: '测试经理' }).ok).toBe(true)
    expect(store.list().map((r) => r.name).sort()).toEqual(['版本经理', '测试经理'].sort())
    expect(store.list().every((r) => /^role-[0-9a-f]{8}$/.test(r.id))).toBe(true)
  })

  it('REFUSES a draft holding a credential, says where, and writes nothing', () => {
    const { store, dir } = makeStore()
    const secret = `sk-ant-${'a'.repeat(30)}`
    const saved = store.save({ ...draft, skills: [{ name: 'gate', description: 'Use when', body: `export KEY=${secret}` }] })
    expect(saved.ok).toBe(false)
    if (saved.ok) return
    expect(saved.findings).toContainEqual({ where: 'skill gate · body', kind: 'anthropic-key' })
    expect(saved.error).toContain('skill gate · body')
    expect(readdirSync(dir)).toEqual([])
  })

  it('REFUSES a value this Mac holds sealed', () => {
    const { store } = makeStore((t) => t.split('hunter2-sealed-value').join('[redacted]'))
    const saved = store.save({ ...draft, prompt: 'Log in with hunter2-sealed-value.' })
    expect(saved.ok).toBe(false)
    if (!saved.ok) expect(saved.findings).toEqual([{ where: 'prompt', kind: 'sealed-value' }])
  })

  it('masks the owner home in what it saves', () => {
    const { store } = makeStore()
    const saved = store.save({ ...draft, prompt: `Work in ${homedir()}/workspace/app.` })
    expect(saved.ok && saved.role.prompt).toBe('Work in {{home}}/workspace/app.')
  })

  it('replaces a role of the same name whole', () => {
    const { store } = makeStore()
    store.save(draft)
    const again = store.save({ ...draft, skills: [draft.skills[0]] })
    expect(again.ok && again.replaced).toBe(true)
    const [role] = store.list()
    expect(role.skills.map((s) => s.name)).toEqual(['gate'])
    expect(existsSync(path.join(role.dir, 'skills', 'verify'))).toBe(false)
  })

  it('deletes a role', () => {
    const { store } = makeStore()
    store.save(draft)
    expect(store.delete('Release Check')).toBe(true)
    expect(store.list()).toEqual([])
    expect(store.delete('Release Check')).toBe(false)
  })
})

describe('a role.json edited on disk', () => {
  it('drops a skill whose name would build a path outside the role', () => {
    const { store } = makeStore()
    const saved = store.save(draft)
    if (!saved.ok) throw new Error(saved.error)
    const file = path.join(saved.role.dir, 'role.json')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    raw.skills.push({ name: '../../escape', description: 'x' })
    writeFileSync(file, JSON.stringify(raw))
    expect(store.get('Release Check')?.skills.map((s) => s.name)).toEqual(['gate', 'verify'])
  })

  it('scans the source fields too', () => {
    const { store } = makeStore()
    const saved = store.save({ ...draft, source: { ...draft.source, agent: `ghp_${'c'.repeat(36)}` } })
    expect(saved.ok).toBe(false)
  })
})

describe('legacy roles (pre-v2 <slug>.json)', () => {
  const legacy = { name: 'Forge', preset: 'Claude Code', command: 'claude --model opus', rolePrompt: 'You forge.', savedAt: 3 }

  it('are listed as an executor with no skills, keeping their command', () => {
    const { store, dir } = makeStore()
    writeFileSync(path.join(dir, 'forge.json'), JSON.stringify(legacy))
    const [role] = store.list()
    expect(role).toMatchObject({ name: 'Forge', kind: 'executor', prompt: 'You forge.', skills: [], legacy: true, command: 'claude --model opus', preset: 'Claude Code' })
  })

  it('are rewritten as v2 when saved again, and the old file goes', () => {
    const { store, dir } = makeStore()
    writeFileSync(path.join(dir, 'forge.json'), JSON.stringify(legacy))
    expect(store.save({ ...draft, name: 'Forge' }).ok).toBe(true)
    expect(existsSync(path.join(dir, 'forge.json'))).toBe(false)
    expect(store.list()).toHaveLength(1)
    expect(store.list()[0].legacy).toBeUndefined()
  })

  it('skip the retired checkpoint session copies folder', () => {
    const { store, dir } = makeStore()
    writeFileSync(path.join(dir, 'forge.json'), JSON.stringify(legacy))
    mkdirSync(path.join(dir, 'sessions'))
    expect(store.list().map((r) => r.name)).toEqual(['Forge'])
  })
})
