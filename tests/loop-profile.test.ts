import { describe, expect, it } from 'vitest'
import { profileLoop, profileMsOf, summarizeProfile, LOOP_PROFILE_MAX_MS, LOOP_PROFILE_DEFAULT_MS } from '../src/main/loop-profile'

const frame = (functionName: string, lineNumber = 0, url = 'file:///x/out/daemon/index.js') => ({ functionName, url, lineNumber })

describe('summarizeProfile', () => {
  it('lists own and inclusive time by function, without paths', () => {
    const profile = {
      nodes: [
        { id: 1, callFrame: frame('(root)', 0, ''), children: [2, 5] },
        { id: 2, callFrame: frame('tick', 9), children: [3, 4] },
        { id: 3, callFrame: frame('existsSync', 4, 'node:fs') },
        { id: 4, callFrame: frame('tick', 9), children: [6] },
        { id: 5, callFrame: frame('(idle)', 0, '') },
        { id: 6, callFrame: frame('', 20) }
      ],
      samples: [3, 3, 2, 5, 6, 3],
      timeDeltas: [1000, 1000, 500, 7000, 250, 1000]
    }
    const got = summarizeProfile(profile)
    expect(got.sampledMs).toBe(11)
    expect(got.self[0]).toEqual({ fn: '(idle)', ms: 7 })
    expect(got.self[1]).toEqual({ fn: 'existsSync node:fs:5', ms: 3 })
    // The recursive tick is counted once: its own 0.5 ms, existsSync's 3 and the anonymous 0.25.
    expect(got.total.find((row) => row.fn === 'tick index.js:10')).toEqual({ fn: 'tick index.js:10', ms: 3.8 })
    expect(got.total.find((row) => row.fn === '(anonymous) index.js:21')).toEqual({ fn: '(anonymous) index.js:21', ms: 0.3 })
    expect(JSON.stringify(got)).not.toContain('/x/out')
  })

  it('keeps the lists short', () => {
    const nodes = Array.from({ length: 200 }, (_, i) => ({ id: i + 1, callFrame: frame(`f${i}`, i) }))
    const got = summarizeProfile({ nodes, samples: nodes.map((n) => n.id), timeDeltas: nodes.map(() => 100) }, 10)
    expect(got.self).toHaveLength(10)
    expect(got.total).toHaveLength(10)
  })
})

describe('profileMsOf', () => {
  it('bounds what a request asks for', () => {
    expect(profileMsOf(null)).toBe(LOOP_PROFILE_DEFAULT_MS)
    expect(profileMsOf('abc')).toBe(LOOP_PROFILE_DEFAULT_MS)
    expect(profileMsOf('-5')).toBe(LOOP_PROFILE_DEFAULT_MS)
    expect(profileMsOf('20')).toBe(100)
    expect(profileMsOf('2500')).toBe(2500)
    expect(profileMsOf('999999')).toBe(LOOP_PROFILE_MAX_MS)
  })
})

describe('profileLoop', () => {
  it('profiles this thread, one request at a time', async () => {
    const first = profileLoop(150)
    expect(await profileLoop(50)).toBeNull()
    const spinUntil = Date.now() + 60
    let n = 0
    while (Date.now() < spinUntil) n += Math.sqrt(n + 1)
    const got = await first
    expect(got).not.toBeNull()
    expect(got!.sampledMs).toBeGreaterThan(50)
    expect(got!.self.length).toBeGreaterThan(0)
    expect(await profileLoop(20)).not.toBeNull()
  })
})
