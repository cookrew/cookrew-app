// An agent parked on its subagents (owner 2026-11-29): its face and its word.
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { InkAvatar } from '../src/renderer/src/zoom/InkAvatar'
import { AgentFace } from '../src/renderer/src/zoom/AgentFace'
import { delegatingWord, isDelegating, shownWordOf } from '../src/renderer/src/zoom/ink-status'
import { setSubagents, subagentStore } from '../src/renderer/src/subagent-store'
import type { SubagentInfo } from '../src/shared/subagents'

const count = (html: string, cls: string): number => html.split(`class="${cls}`).length - 1

describe('the word', () => {
  it('says how many subagents an idle or replied agent waits on', () => {
    expect(isDelegating('idle', 2)).toBe(true)
    expect(isDelegating('done', 1)).toBe(true)
    expect(shownWordOf('idle', 2)).toBe('waiting for 2 subagents')
    expect(delegatingWord(1)).toBe('waiting for 1 subagent')
  })
  it('leaves working, needs-you, failed and offline their own word', () => {
    for (const s of ['working', 'waiting', 'failed', 'offline'] as const) expect(isDelegating(s, 3)).toBe(false)
    expect(shownWordOf('waiting', 3)).toBe('needs you')
    expect(shownWordOf('idle', 0, 'resting')).toBe('resting')
  })
})

describe('the face', () => {
  it('draws a bead per subagent and the running count while parked, with no lap or tick', () => {
    const html = renderToStaticMarkup(<InkAvatar id="relay" preset="claude" status="done" subagents={['running', 'done', 'running']} />)
    expect(count(html, 'ink-bead ')).toBe(3)
    expect(html).toContain('class="ink-bead running"')
    expect(html).toContain('class="ink-bead done"')
    expect(html).toMatch(/class="ink-seal"[\s\S]*>2<\/text>/)
    expect(html).not.toContain('ink-lap')
    expect(html).not.toContain('ink-corner')
  })
  it('caps the beads at six; the seal still counts them all', () => {
    const html = renderToStaticMarkup(<InkAvatar id="relay" preset="claude" status="idle" subagents={Array(8).fill('running')} />)
    expect(count(html, 'ink-bead ')).toBe(6)
    expect(html).toContain('>8</text>')
  })
  it('keeps a working face working, with the seal only', () => {
    const html = renderToStaticMarkup(<InkAvatar id="relay" preset="claude" status="working" subagents={['running']} />)
    expect(html).toContain('ink-lap')
    expect(html).not.toContain('ink-beads')
    expect(html).toContain('ink-seal')
  })
  it('draws nothing new without subagents, or when all have returned on a working face', () => {
    expect(renderToStaticMarkup(<InkAvatar id="relay" preset="claude" status="idle" />)).not.toMatch(/ink-(bead|seal)/)
    expect(renderToStaticMarkup(<InkAvatar id="relay" preset="claude" status="working" subagents={['done']} />)).not.toMatch(/ink-(bead|seal)/)
  })
})

describe('AgentFace', () => {
  afterEach(() => subagentStore.clear())
  const sub = (id: string, state: SubagentInfo['state']): SubagentInfo => ({ id, type: 'tdd-guide', description: '', background: true, state, startedAt: 1, lastAt: 1, tokens: 0, latest: '' })
  it('reads the card\'s subagents from the store', () => {
    setSubagents('relay', [sub('a', 'running'), sub('b', 'running')])
    const html = renderToStaticMarkup(<AgentFace id="relay" preset="claude" status="idle" />)
    expect(count(html, 'ink-bead ')).toBe(2)
    setSubagents('relay', [])
    expect(renderToStaticMarkup(<AgentFace id="relay" preset="claude" status="idle" />)).not.toContain('ink-bead')
  })
})

describe('a snapshot replaces what the store held', () => {
  afterEach(() => subagentStore.clear())
  it('drops the cards it does not name and keeps the ones it does', async () => {
    const { replaceSubagents } = await import('../src/renderer/src/subagent-store')
    const s = (id: string): SubagentInfo => ({ id, type: 't', description: '', background: true, state: 'running', startedAt: 1, lastAt: 1, tokens: 0, latest: '' })
    setSubagents('gone', [s('a')])
    setSubagents('kept', [s('b')])
    replaceSubagents({ kept: [s('c')], empty: [] })
    expect(Object.keys(subagentStore.getSnapshot()).sort()).toEqual(['kept'])
    expect(subagentStore.get('kept')?.[0].id).toBe('c')
  })
})
