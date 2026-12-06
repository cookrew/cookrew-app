import { describe, expect, it } from 'vitest'
import {
  parseRoleDraft,
  renderSkillMd,
  roleId,
  roleMessage,
  rolePointerMessage,
  skillMdBody,
  skillName
} from '../src/shared/role'

const draft = (patch: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: 'Release check',
  kind: 'coordinator',
  lane: 'release',
  summary: 'Checks a release',
  prompt: 'You are the release checker.',
  skills: [{ name: 'Ship Check', description: 'Use when a release is cut', body: '1. run the gate' }],
  ...patch
})

describe('names a harness can load (/<role>:<skill>)', () => {
  it('turns spaces, slashes and dots into one kebab-case token', () => {
    expect(skillName('Ship / Check v2.1')).toBe('ship-check-v2-1')
    expect(skillName('  --a//b--  ')).toBe('a-b')
    expect(roleId('QA / Test Manager')).toBe('qa-test-manager')
  })

  it('gives a Chinese name a stable hashed id instead of an empty one', () => {
    const a = roleId('版本经理')
    const b = roleId('测试经理')
    expect(a).toMatch(/^role-[0-9a-f]{8}$/)
    expect(a).toBe(roleId('版本经理'))
    expect(a).not.toBe(b)
    expect(skillName('发版检查')).toMatch(/^skill-[0-9a-f]{8}$/)
    expect(skillName('发版检查')).not.toBe(skillName('测试计划'))
  })

  it('keeps every generated name inside the plugin-name alphabet', () => {
    for (const raw of ['版本 / 经理', 'a', 'Ü', '../etc/passwd', 'x'.repeat(200)]) {
      expect(roleId(raw)).toMatch(/^[a-z0-9-]+$/)
      expect(skillName(raw)).toMatch(/^[a-z0-9-]+$/)
      expect(skillName(raw).length).toBeLessThanOrEqual(64)
    }
  })
})

describe('parseRoleDraft', () => {
  it('normalises a model answer', () => {
    const parsed = parseRoleDraft(draft())
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value.skills[0].name).toBe('ship-check')
    expect(parsed.value.lane).toBe('release')
  })

  it('drops a lane on a kind that has none and defaults an unknown kind to executor', () => {
    const parsed = parseRoleDraft(draft({ kind: 'boss', lane: 'test' }))
    expect(parsed.ok && parsed.value.kind).toBe('executor')
    expect(parsed.ok && parsed.value.lane).toBeUndefined()
  })

  it('refuses what a role cannot do without', () => {
    expect(parseRoleDraft(draft({ name: ' ' })).ok).toBe(false)
    expect(parseRoleDraft(draft({ prompt: '' })).ok).toBe(false)
    expect(parseRoleDraft(draft({ skills: [{ name: 'a-b', description: '', body: 'x' }] })).ok).toBe(false)
    const twice = { name: 'Same Name', description: 'Use when', body: 'x' }
    expect(parseRoleDraft(draft({ skills: [twice, { ...twice, name: 'same / name' }] })).ok).toBe(false)
    expect(parseRoleDraft(draft({ skills: Array.from({ length: 7 }, (_, i) => ({ ...twice, name: `s${i}x` })) })).ok).toBe(false)
  })
})

describe('SKILL.md', () => {
  it('round-trips a body and quotes a description that would break YAML', () => {
    const skill = { name: 'ship-check', description: 'Use when: "quoted" # not a comment', body: '1. step\n2. step' }
    const md = renderSkillMd(skill)
    expect(md.startsWith('---\nname: ship-check\ndescription: "Use when: \\"quoted\\" # not a comment"\n---')).toBe(true)
    expect(skillMdBody(md)).toBe(skill.body)
  })
})

describe('what the agent is told', () => {
  it('points a file-reading agent at its role file and never carries the text', () => {
    const msg = rolePointerMessage({ name: 'QA' }, '/x/role-sessions/t1/given/ROLE.md')
    expect(msg).toContain('/x/role-sessions/t1/given/ROLE.md')
    expect(msg).not.toContain('replaces')
  })

  it('names the role a second one replaces', () => {
    expect(rolePointerMessage({ name: 'QA' }, '/f', { replaces: 'Release' })).toContain('It replaces the role "Release"')
    expect(roleMessage({ name: 'QA', kind: 'executor', prompt: 'p' }, [], { replaces: 'Release' })).toContain('"Release"')
  })

  it('inlines skill bodies for an agent that reads no files', () => {
    const msg = roleMessage({ name: 'QA', kind: 'executor', prompt: 'Do QA.' }, [{ name: 'qa-pass', description: 'Use when testing', body: '1. test it' }])
    expect(msg).toContain('Do QA.')
    expect(msg).toContain('### qa-pass')
    expect(msg).toContain('1. test it')
  })
})
