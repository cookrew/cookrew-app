// The sweep that tells the renderer and the phone about subagents (src/main/subagent-sweep.ts).
import { describe, expect, it } from 'vitest'
import { SubagentSweep, type SweepCard } from '../src/main/subagent-sweep'
import type { SubagentInfo } from '../src/shared/subagents'

const sub = (id: string, state: SubagentInfo['state'] = 'running', latest = 'Read a.ts'): SubagentInfo => ({ id, type: 'Explore', description: 'look', background: true, state, startedAt: 1, lastAt: 2, tokens: 10, latest })

function rig(cards: SweepCard[]) {
  const lists = new Map<string, SubagentInfo[]>()
  const reads: { transcript: string; started: number | null }[] = []
  const said: { terminalId: string; subagents: SubagentInfo[] }[] = []
  let locates = 0
  let holders = [{ pid: 1, sessionId: 's1', kind: 'interactive', startedAt: 100 }]
  const sweep = new SubagentSweep({
    cards: () => cards,
    holders: () => holders,
    locate: (cwd, sid) => {
      locates++
      return `${cwd}/${sid}.jsonl`
    },
    read: async (transcript, started) => {
      reads.push({ transcript, started })
      return lists.get(transcript) ?? []
    },
    announce: (row) => said.push(row)
  })
  return { sweep, lists, reads, said, locates: () => locates, setHolders: (h: typeof holders) => (holders = h) }
}

describe('SubagentSweep', () => {
  it('announces a card only when its list changes, and says when it empties', async () => {
    const r = rig([{ id: 'relay', cwd: '/w', sessionId: 's1' }])
    await r.sweep.tick()
    expect(r.said).toEqual([])
    r.lists.set('/w/s1.jsonl', [sub('a1')])
    await r.sweep.tick()
    await r.sweep.tick()
    expect(r.said).toEqual([{ terminalId: 'relay', subagents: [sub('a1')] }])
    expect(r.sweep.snapshot()).toEqual({ relay: [sub('a1')] })
    r.lists.set('/w/s1.jsonl', [sub('a1', 'running', 'Edit b.ts')])
    await r.sweep.tick()
    expect(r.said).toHaveLength(2)
    r.lists.set('/w/s1.jsonl', [])
    await r.sweep.tick()
    expect(r.said.at(-1)).toEqual({ terminalId: 'relay', subagents: [] })
    expect(r.sweep.snapshot()).toEqual({})
  })

  it('passes the live process start, or null when no process holds the session', async () => {
    const r = rig([{ id: 'relay', cwd: '/w', sessionId: 's1' }, { id: 'velvet', cwd: '/v', sessionId: 's2' }])
    await r.sweep.tick()
    expect(r.reads).toEqual([{ transcript: '/w/s1.jsonl', started: 100 }, { transcript: '/v/s2.jsonl', started: null }])
  })

  it('trusts no process that never said when it started', async () => {
    const r = rig([{ id: 'relay', cwd: '/w', sessionId: 's1' }])
    r.setHolders([{ pid: 1, sessionId: 's1', kind: 'interactive' } as never])
    await r.sweep.tick()
    expect(r.reads[0].started).toBeNull()
  })

  it('looks a transcript up once per session, and clears a card that left', async () => {
    const cards: SweepCard[] = [{ id: 'relay', cwd: '/w', sessionId: 's1' }]
    const r = rig(cards)
    r.lists.set('/w/s1.jsonl', [sub('a1')])
    await r.sweep.tick()
    await r.sweep.tick()
    expect(r.locates()).toBe(1)
    cards.pop()
    await r.sweep.tick()
    expect(r.said.at(-1)).toEqual({ terminalId: 'relay', subagents: [] })
  })

  it('skips a card whose read failed and does not overlap itself', async () => {
    let release: () => void = () => undefined
    let calls = 0
    const sweep = new SubagentSweep({
      cards: () => [{ id: 'x', cwd: '/w', sessionId: 's' }],
      holders: () => [],
      locate: () => '/w/s.jsonl',
      read: () => {
        calls++
        return new Promise((_, reject) => (release = () => reject(new Error('EIO'))))
      },
      announce: () => {
        throw new Error('nothing to announce')
      }
    })
    const first = sweep.tick()
    await sweep.tick()
    release()
    await first
    expect(calls).toBe(1)
  })
})
