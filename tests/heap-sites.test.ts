// The health readout says how large the heap is; this says whose it is. Measured 2026-12-25:
// 160 to 230 MB of heap in use in the daemon, and nothing that could name what held it.
import { afterEach, describe, expect, it } from 'vitest'
import { heapSites, stopHeapSites, summarizeHeap, type HeapSiteNode } from '../src/main/heap-sites'

const frame = (functionName: string, lineNumber = 0, url = 'file:///x/out/daemon/index.js') => ({ functionName, url, lineNumber })
const node = (functionName: string, lineNumber: number, selfSize: number, children: HeapSiteNode[] = [], url?: string): HeapSiteNode => ({
  callFrame: frame(functionName, lineNumber, url),
  selfSize,
  children
})

describe('summarizeHeap', () => {
  it('lists what is alive by the function that allocated it, own and inclusive, without paths', () => {
    const head = node('(root)', 0, 0, [
      node('load', 9, 1024, [node('parse', 4, 4096, [], 'node:internal/json'), node('load', 9, 0, [node('', 20, 2048)])]),
      node('feed', 30, 512)
    ], '')
    const got = summarizeHeap(head, 1234.6)
    expect(got.sampledForMs).toBe(1235)
    expect(got.liveKb).toBe(8)
    expect(got.self[0]).toEqual({ fn: 'parse json:5', kb: 4 })
    expect(got.self.find((row) => row.fn === 'load index.js:10')).toEqual({ fn: 'load index.js:10', kb: 1 })
    // The recursive load is counted once: its own 1 KB, parse's 4 and the anonymous 2.
    expect(got.total.find((row) => row.fn === 'load index.js:10')).toEqual({ fn: 'load index.js:10', kb: 7 })
    expect(got.total.find((row) => row.fn === '(root)')).toEqual({ fn: '(root)', kb: 8 })
    expect(JSON.stringify(got)).not.toContain('/x/out')
  })

  it('keeps the lists short', () => {
    const head = node('(root)', 0, 0, Array.from({ length: 200 }, (_, i) => node(`f${i}`, i, 1024 * (i + 1))), '')
    const got = summarizeHeap(head, 0, 10)
    expect(got.self).toHaveLength(10)
    expect(got.total).toHaveLength(10)
    expect(got.self[0]).toEqual({ fn: 'f199 index.js:200', kb: 200 })
  })
})

describe('heapSites', () => {
  afterEach(async () => {
    await stopHeapSites()
  })

  const held: number[][] = []
  /** About 32 MB that stays alive, allocated here. */
  function holdNumbers(): void {
    for (let i = 0; i < 4000; i += 1) held.push(Array.from({ length: 1000 }, (_, k) => k + i + 0.5))
  }

  it('begins with the first ask, then names the function that allocated what is alive', async () => {
    let clock = 1000
    const first = await heapSites(() => clock)
    expect(first.sampledForMs).toBe(0)
    holdNumbers()
    clock += 250
    const got = await heapSites(() => clock)
    expect(got.sampledForMs).toBe(250)
    expect(got.liveKb).toBeGreaterThan(8 * 1024)
    const mine = got.total.find((row) => row.fn.startsWith('holdNumbers '))
    expect(mine).toBeDefined()
    expect(mine!.kb).toBeGreaterThan(8 * 1024)
    held.length = 0
  })

  it('ends when told to, says what it held, and begins again with the next ask', async () => {
    await heapSites()
    const last = await stopHeapSites()
    expect(last).not.toBeNull()
    expect(await stopHeapSites()).toBeNull()
    expect((await heapSites()).sampledForMs).toBeLessThan(1000)
  })
})
