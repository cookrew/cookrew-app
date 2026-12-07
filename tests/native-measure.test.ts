import { mkdtempSync, readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { MEASURE_HOLDS, readMeasured } from '../src/main/board-holds'
import { LABEL_MAX } from '../src/shared/use-signal'
import { createLocalNoteServer } from '../note-site/server.mjs'
// @ts-expect-error The CDP helpers are shared with the JS site screenshot scripts.
import { tab } from '../scripts/site-demo/cdp.mjs'

// The desktop web view's own measuring script (native/native_measure.js, embedded in the Go app), run
// on the real board page in a real Chrome: a row whose task is long and full of emoji is found by its
// id, where its label, cut by the daemon at LABEL_MAX UTF-16 units and by the page at 60 code points,
// no longer matches.
const port = Number(process.env.NOTE_QA_CHROME_PORT)
const body = readFileSync('native/native_measure.js', 'utf8')

it.skipIf(!port)('finds a long emoji row by its id, where its cut label misses', async () => {
  const server = createLocalNoteServer({ data: mkdtempSync(path.join(tmpdir(), 'native-measure-')) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const op = (input: string, value: string) => fetch(`${origin}/api/d/team/op`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input, value }) })
  const browser = await tab(port)
  try {
    await op('new', 'Atlas: Fix the login')
    await op('new', `Quinn: ${'🚀 ship the build '.repeat(6)}`)
    await browser.size(1180, 760, { dsf: 1 })
    await browser.go(`${origin}/d/team`)
    await browser.until(`document.querySelector('#L2')`, 'board drawn')
    const holds = readMeasured(await browser.value(MEASURE_HOLDS))?.holds ?? []
    const quinn = holds.find((h) => h.claim === 'Quinn')
    expect(quinn?.line).toBe('L2')
    expect(quinn?.label.length).toBe(LABEL_MAX)
    const want = ['line:L2', quinn?.label ?? '']
    const answer = await browser.value(`(async () => { const want = ${JSON.stringify(want)};\n${body} })()`) as { w: number; h: number; rects: Record<string, number[]> }
    expect([answer.w, answer.h]).toEqual([1180, 760])
    const row = answer.rects['line:L2']
    expect(row).toHaveLength(6)
    expect(row[1]).toBeCloseTo(quinn?.box.y ?? -1, 0)
    expect(row[5]).toBeGreaterThan(row[1])
    expect(row[5]).toBeLessThan(row[1] + row[3])
    expect(answer.rects[quinn?.label ?? '']).toBeUndefined()
  } finally {
    await browser.close()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}, 60_000)
