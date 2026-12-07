import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { expandPlaceholders, installRoleSession, removeRoleSession, sweepRoleSessions } from '../src/main/role-session'
import type { SavedRole } from '../src/shared/role'

const role: SavedRole = {
  schema: 'cookrew.role/2',
  id: 'qa-lead',
  name: 'QA Lead',
  kind: 'coordinator',
  lane: 'test',
  summary: 'Leads QA',
  prompt: 'Test in {{dir0}}, notes in {{home}}/notes. MARKER-PROMPT-7731',
  skills: [{ name: 'qa-pass', description: 'Use when a SHA arrives' }],
  savedAt: 1,
  dir: '/library/qa-lead'
}
const skills = [{ name: 'qa-pass', description: 'Use when a SHA arrives', body: '1. cd {{dir0}} && npm test' }]

const root = (): string => mkdtempSync(path.join(tmpdir(), 'role-sessions-'))

describe('a role installed for one session', () => {
  it('copies the role into the card\'s own folder with its paths, and ROLE.md names each skill by path', () => {
    const r = root()
    const installed = installRoleSession(role, skills, { terminalId: 't-1', cwd: '/work/app' }, 'given', r)
    expect(installed.dir).toBe(path.join(r, 't-1', 'given'))
    expect(readFileSync(path.join(installed.dir, 'prompt.md'), 'utf8')).toBe(`Test in /work/app, notes in ${homedir()}/notes. MARKER-PROMPT-7731\n`)
    const skillFile = path.join(installed.dir, 'skills', 'qa-pass', 'SKILL.md')
    expect(readFileSync(skillFile, 'utf8')).toContain('1. cd /work/app && npm test')
    const roleFile = readFileSync(installed.roleFile, 'utf8')
    expect(roleFile).toContain('MARKER-PROMPT-7731')
    expect(roleFile).toContain(skillFile)
    expect(roleFile).toContain('Your lane: test.')
    expect(JSON.parse(readFileSync(path.join(installed.dir, '.claude-plugin', 'plugin.json'), 'utf8')).name).toBe('qa-lead')
  })

  it('writes nothing outside its root', () => {
    const r = root()
    installRoleSession(role, skills, { terminalId: 't-1', cwd: '/work/app' }, 'given', r)
    expect(readdirSync(r)).toEqual(['t-1'])
  })

  it('keeps the recruited (launch) and the given role apart, and removes one slot or the card', () => {
    const r = root()
    installRoleSession(role, skills, { terminalId: 't-1', cwd: '/w' }, 'launch', r)
    installRoleSession({ ...role, id: 'other', name: 'Other' }, [], { terminalId: 't-1', cwd: '/w' }, 'given', r)
    removeRoleSession('t-1', 'given', r)
    expect(existsSync(path.join(r, 't-1', 'given'))).toBe(false)
    expect(existsSync(path.join(r, 't-1', 'launch', 'ROLE.md'))).toBe(true)
    removeRoleSession('t-1', undefined, r)
    expect(existsSync(path.join(r, 't-1'))).toBe(false)
  })

  it('replaces the old copy whole when another role is given', () => {
    const r = root()
    installRoleSession(role, skills, { terminalId: 't-1', cwd: '/w' }, 'given', r)
    installRoleSession({ ...role, id: 'other', name: 'Other' }, [], { terminalId: 't-1', cwd: '/w' }, 'given', r)
    expect(existsSync(path.join(r, 't-1', 'given', 'skills', 'qa-pass'))).toBe(false)
  })

  it('refuses a skill whose name is not a plain folder name', () => {
    const r = root()
    for (const name of ['../escape', 'a/b', '.hidden', 'UPPER']) {
      expect(() => installRoleSession(role, [{ ...skills[0], name }], { terminalId: 't-1', cwd: '/w' }, 'given', r)).toThrow(/Not a skill name/)
    }
    expect(readdirSync(r)).toEqual([])
  })

  it('refuses a card id that is not a plain token', () => {
    expect(() => installRoleSession(role, skills, { terminalId: '../etc', cwd: '/w' }, 'given', root())).toThrow(/Not a card id/)
  })

  it('sweeps the copies of cards that are gone', () => {
    const r = root()
    for (const id of ['live', 'gone']) mkdirSync(path.join(r, id))
    expect(sweepRoleSessions((id) => id === 'live', r)).toEqual(['gone'])
    expect(readdirSync(r)).toEqual(['live'])
  })

  it('expands only the card\'s own placeholders', () => {
    expect(expandPlaceholders('{{dir0}} {{dir1}} {{home}}', '/w', '/h')).toBe('/w {{dir1}} /h')
  })
})
