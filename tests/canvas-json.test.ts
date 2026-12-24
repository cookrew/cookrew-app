// A canvas's JSON is kept with the canvas. What a client gets must be, byte for
// byte, what making it again would give, and never a canvas or a chip from before.
import { describe, expect, it } from 'vitest'
import { canvasAnswer, enrichStateWithGit, liteStateJson } from '../src/main/canvas-json'
import { contentTag } from '../src/main/http-compress'
import type { GitInfo, WorkspaceState } from '../src/shared/model'
import { GIT, note, terminal } from './fleet-fixture'

const canvas = (): WorkspaceState => ({
  name: 'W "one"',
  dir: '/work/invented',
  dirs: ['/work/invented'],
  nodes: [terminal('a', 'Ada', 'claude'), terminal('b', 'Bo', 'codex', { cwd: '/elsewhere' }), note('n', 'a “plan”\n')],
  connections: []
})
const lookup = (branch: string) => async (dir: string) => ({ ...GIT, root: dir, branch }) as GitInfo

describe('the canvas answer', () => {
  it('is what stringifying the enriched canvas gives, under its own hash', async () => {
    const state = canvas()
    const { body, tag } = await canvasAnswer(state, lookup('main'))
    expect(body.toString()).toBe(JSON.stringify(await enrichStateWithGit(state, lookup('main'))))
    expect(tag).toBe(contentTag(body))
  })

  it('is kept while the canvas and its chips are, and made again when either moves', async () => {
    const state = canvas()
    const first = await canvasAnswer(state, lookup('main'))
    // Another lookup, equal chips: the git cache answers a new object every few seconds.
    expect(await canvasAnswer(state, lookup('main'))).toBe(first)
    expect((await canvasAnswer(state, lookup('next'))).body.toString()).toContain('"branch":"next"')
    const renamed = { ...state, name: 'two' }
    expect((await canvasAnswer(renamed, lookup('next'))).body.toString()).toContain('"name":"two"')
  })
})

describe('the lite state', () => {
  const made = async (state: WorkspaceState, branch: string, running: string[], activities: Record<string, unknown>) => {
    const rich = await enrichStateWithGit(state, lookup(branch))
    return JSON.stringify({
      workspace: rich.name,
      nodes: rich.nodes.map((node) => (node.kind === 'terminal' ? { ...node, running: running.includes(node.id) } : node)),
      dirsGit: rich.dirsGit,
      activities,
      voiceEnabled: true
    })
  }

  it('says the same bytes as making it whole, as panes, chips and activities move', async () => {
    const state = canvas()
    const steps: Array<[string, string[], Record<string, unknown>]> = [
      ['main', ['a'], { a: { phase: 'thinking' } }],
      ['main', ['a'], { a: { phase: 'replied' } }],
      ['main', ['a', 'b'], {}],
      ['next', ['b'], { b: { lines: ['x'] } }]
    ]
    for (const [branch, running, activities] of steps) {
      const json = await liteStateJson(state, lookup(branch), (id) => running.includes(id), { activities, voiceEnabled: true })
      expect(json).toBe(await made(state, branch, running, activities))
    }
  })
})
