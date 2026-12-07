import { homedir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { buildDigest, distillerFor, distillRole, extractJsonObject } from '../src/main/role-distill'
import type { TurnRecord } from '../src/shared/turn'

const turn = (index: number, prompt: string, reply: string): TurnRecord => ({ index, prompt, reply, startedAt: index, endedAt: index + 1 })
const noScrub = (t: string): string => t

const answer = (patch: Record<string, unknown> = {}): string =>
  'Here you go:\n```json\n' +
  JSON.stringify({
    name: 'Release check',
    kind: 'coordinator',
    lane: 'release',
    summary: 'Checks releases',
    prompt: 'You check releases in {{dir0}}.',
    skills: [{ name: 'Gate Run', description: 'Use when a build is ready', body: '1. npm run gate' }],
    ...patch
  }) +
  '\n```'

describe('the digest the model sees', () => {
  it('keeps the newest turns that fit, written oldest first', () => {
    const turns = Array.from({ length: 50 }, (_, i) => turn(i + 1, `ask ${i + 1}`, 'x'.repeat(900)))
    const d = buildDigest({ turns, cwd: '/w', scrub: noScrub, budget: 5_000 })
    expect(d).not.toBeNull()
    if (!d) return
    expect(d.to).toBe(50)
    expect(d.from).toBeGreaterThan(40)
    expect(d.text.indexOf(`### Turn ${d.from}`)).toBeLessThan(d.text.indexOf('### Turn 50'))
    expect(d.text.length).toBeLessThanOrEqual(5_000)
  })

  it('takes out secrets, the card folder and the owner home before anything leaves', () => {
    const scrub = (t: string): string => t.split('sealed-secret-xyz').join('[redacted]')
    const d = buildDigest({
      turns: [turn(1, `deploy with sealed-secret-xyz from /work/app/src`, `done in ${homedir()}/tmp`)],
      cwd: '/work/app',
      scrub
    })
    expect(d?.text).not.toContain('sealed-secret-xyz')
    expect(d?.text).toContain('{{dir0}}/src')
    expect(d?.text).toContain('{{home}}/tmp')
    expect(d?.text).not.toContain(homedir())
  })

  it('scrubs a turn whole before cutting it, so a cut never leaves part of a secret', () => {
    const secret = 'SEALED-VALUE-0123456789'
    const prompt = `${'x'.repeat(1_995)}${secret} tail`
    const scrub = (t: string): string => t.split(secret).join('[redacted]')
    const d = buildDigest({ turns: [turn(1, prompt, 'r')], cwd: '/w', scrub })
    expect(d?.text).not.toContain('SEALED')
  })

  it('is null for a card with no turns', () => {
    expect(buildDigest({ turns: [turn(1, ' ', ' ')], cwd: '/w', scrub: noScrub })).toBeNull()
  })
})

describe('distillRole', () => {
  it('turns a model answer into a draft and saves nothing', async () => {
    let asked = ''
    const result = await distillRole({
      agent: 'Version Man',
      preset: 'Claude Code',
      turns: [turn(3, 'ship 0.7.14', 'shipped'), turn(4, 'verify', 'verified')],
      cwd: '/w',
      scrub: noScrub,
      complete: async (prompt) => {
        asked = prompt
        return answer()
      },
      now: () => 99
    })
    expect(asked).toContain('ship 0.7.14')
    expect(result.draft).toMatchObject({ name: 'Release check', kind: 'coordinator', lane: 'release' })
    expect(result.draft.skills[0].name).toBe('gate-run')
    expect(result.draft.source).toEqual({ agent: 'Version Man', preset: 'Claude Code', turns: { from: 3, to: 4 }, distilledAt: 99 })
    expect(result.findings).toEqual([])
  })

  it('reports a secret the model wrote back as a finding', async () => {
    const result = await distillRole({
      agent: 'A',
      preset: 'Codex',
      turns: [turn(1, 'p', 'r')],
      cwd: '/w',
      scrub: noScrub,
      complete: async () => answer({ prompt: `Use ghp_${'a'.repeat(36)} to push.` })
    })
    expect(result.findings).toEqual([{ where: 'prompt', kind: 'github-token' }])
  })

  it('says why when the answer is not a role', async () => {
    const base = { agent: 'A', preset: 'Codex', turns: [turn(1, 'p', 'r')], cwd: '/w', scrub: noScrub }
    await expect(distillRole({ ...base, complete: async () => 'no json here' })).rejects.toThrow(/not a role/)
    await expect(distillRole({ ...base, complete: async () => answer({ prompt: '' }) })).rejects.toThrow(/needs a prompt/)
    await expect(distillRole({ ...base, turns: [], complete: async () => answer() })).rejects.toThrow(/no finished turns/)
  })
})

describe('extractJsonObject', () => {
  it('finds the first balanced object, braces inside strings included', () => {
    expect(extractJsonObject('x {"a": "}{", "b": {"c": 1}} y {"z": 2}')).toEqual({ a: '}{', b: { c: 1 } })
    expect(() => extractJsonObject('{"a": 1')).toThrow(/cut off/)
  })
})

describe('distillerFor', () => {
  it('runs Claude with no tools, no MCP and no saved session; Codex read-only when only it is here', () => {
    const claude = distillerFor((bin) => bin === 'claude', undefined)
    expect(claude?.args).toEqual(expect.arrayContaining(['--print', '--tools', '', '--strict-mcp-config', '--no-session-persistence']))
    const codex = distillerFor((bin) => bin === 'codex', undefined)
    expect(codex?.args).toEqual(['exec', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '-'])
    expect(distillerFor(() => false, undefined)).toBeNull()
  })

  it('reads Claude\'s JSON result and refuses its error', () => {
    const claude = distillerFor((bin) => bin === 'claude', undefined)
    expect(claude?.read(JSON.stringify({ result: 'hi' }))).toBe('hi')
    expect(() => claude?.read(JSON.stringify({ is_error: true, result: 'nope' }))).toThrow('nope')
  })
})
