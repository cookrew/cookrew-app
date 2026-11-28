// The host (cli/cookrew-acp.mjs) running Alma against a FAKE Alma
// (tests/fixtures/hosted/alma-fake.ts): what the Alma app says to the card's
// thread lands in the card's transcript, ~/.cookrew/hosted/alma/<thread>.jsonl,
// as turns Cookrew's own parser reads (src/shared/hosted-trace.ts).

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseHostedTrace } from '../src/shared/hosted-trace'
import { hostedComposerDrawn } from '../src/main/harness-input'
import { ago, startFakeAlma, type FakeAlma } from './fixtures/hosted/alma-fake'

const HOST = path.join(__dirname, '..', 'cli', 'cookrew-acp.mjs')
const running: ChildProcessWithoutNullStreams[] = []
let fake: FakeAlma | null = null

afterEach(async () => {
  for (const child of running.splice(0)) child.kill()
  await fake?.close()
  fake = null
})

interface Host {
  screen: () => string
  type: (keys: string) => void
  until: (test: () => boolean, what: string, ms?: number) => Promise<void>
  exited: Promise<number | null>
}

function host(home: string, cwd: string, extra: string[] = []): Host {
  const child = spawn(process.execPath, [HOST, 'alma', '--base-url', (fake as FakeAlma).url, ...extra], {
    cwd,
    env: { ...process.env, HOME: home, COOKREW_TERMINAL_ID: 'card-1', HERDR_ENV: '' }
  })
  running.push(child)
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { out += d })
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)))
  const until = async (test: () => boolean, what: string, ms = 8000): Promise<void> => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      if (test()) return
      await new Promise((r) => setTimeout(r, 25))
    }
    throw new Error(`timed out: ${what}\n${out.slice(-1500)}`)
  }
  return { screen: () => out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''), type: (keys) => child.stdin.write(keys), until, exited }
}

function dirs(): { home: string; cwd: string } {
  const base = mkdtempSync(path.join(tmpdir(), 'alma-host-'))
  const cwd = path.join(base, 'work')
  mkdirSync(cwd)
  return { home: base, cwd }
}

const file = (home: string): string => path.join(home, '.cookrew', 'hosted', 'alma', 't-1.jsonl')
const lines = (home: string): string[] => (existsSync(file(home)) ? readFileSync(file(home), 'utf8').split('\n').filter(Boolean) : [])
const records = (home: string): Array<Record<string, unknown>> => lines(home).map((l) => JSON.parse(l))
const blocks = (home: string) => parseHostedTrace(lines(home))
const ends = (home: string): number => records(home).filter((r) => r.t === 'end').length
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('the host running Alma: the Alma app and the card share one thread', () => {
  it('an Alma app turn lands in the card’s transcript as its own turn, final only once Alma ends it', async () => {
    fake = await startFakeAlma()
    const { home, cwd } = dirs()
    const h = host(home, cwd)
    await h.until(() => hostedComposerDrawn(h.screen()), 'input box')
    fake.busy = true
    fake.user('from the app')
    fake.assistant([{ type: 'step-start' }, { type: 'text', text: 'partial' }])
    await h.until(() => records(home).some((r) => r.t === 'user' && r.alma === 'u-1') && blocks(home).at(-1)?.reply === 'partial', 'app turn opens')
    expect(blocks(home).at(-1)?.final).toBeUndefined()
    expect(h.screen()).toContain('❯ from the app')
    await sleep(600)
    expect(ends(home)).toBe(0)
    fake.assistant(' and the rest', { reason: 'stop' })
    fake.finish('done')
    await h.until(() => ends(home) === 1, 'app turn ends')
    expect(blocks(home)).toEqual([expect.objectContaining({ prompt: 'from the app', final: true })])
    expect(blocks(home)[0].reply).toContain('partial')
    expect(blocks(home)[0].reply).toContain('and the rest')
    await h.until(() => (h.screen().match(/⏎ send/g) ?? []).length >= 2, 'box drawn again')
  })

  it('the card’s own prompt is one turn in the transcript, bound to Alma’s row, never imported back', async () => {
    fake = await startFakeAlma()
    const { home, cwd } = dirs()
    const h = host(home, cwd)
    await h.until(() => hostedComposerDrawn(h.screen()), 'input box')
    h.type('hello\r')
    await h.until(() => ends(home) === 1, 'own turn ends')
    await sleep(2000) // past an idle poll
    expect(records(home).filter((r) => ['user', 'bind', 'end'].includes(String(r.t))).map((r) => r.t)).toEqual(['user', 'bind', 'end'])
    expect(records(home).find((r) => r.t === 'bind')).toMatchObject({ alma: 'u-1' })
    expect(blocks(home)).toEqual([expect.objectContaining({ prompt: 'hello', reply: 'you said: hello', final: true })])
  })

  it('a prompt typed while an app turn runs waits for it, then runs as the next turn', async () => {
    fake = await startFakeAlma()
    const { home, cwd } = dirs()
    const h = host(home, cwd)
    await h.until(() => hostedComposerDrawn(h.screen()), 'input box')
    fake.busy = true
    fake.user('app first')
    await h.until(() => records(home).some((r) => r.t === 'user' && r.alma === 'u-1'), 'app turn opens')
    h.type('mine next\r')
    await h.until(() => h.screen().includes('queued: mine next'), 'queued')
    fake.assistant('app reply', { reason: 'stop' })
    fake.finish('done')
    await h.until(() => ends(home) === 2, 'both turns end')
    expect(blocks(home).map((b) => [b.prompt, b.final])).toEqual([['app first', true], ['mine next', true]])
  })

  it('a wedged Alma does not hold the card’s boot: the box is drawn while the first read is still out', async () => {
    fake = await startFakeAlma({ statusDelayMs: 6000 })
    const { home, cwd } = dirs()
    const at = Date.now()
    const h = host(home, cwd)
    await h.until(() => hostedComposerDrawn(h.screen()), 'input box while Alma hangs', 4000)
    expect(Date.now() - at).toBeLessThan(4000)
  })

  it('a resumed card writes the turns it missed into the same transcript, once', async () => {
    fake = await startFakeAlma()
    const { home, cwd } = dirs()
    const first = host(home, cwd)
    await first.until(() => hostedComposerDrawn(first.screen()), 'input box')
    first.type('hello\r')
    await first.until(() => ends(home) === 1, 'own turn')
    first.type('\x04')
    expect(await first.exited).toBe(0)
    // While the card is closed, the person carries on in the Alma app.
    fake.user('while away', { at: ago(20_000) })
    fake.assistant('missed reply', { reason: 'stop', at: ago(19_000) })
    const second = host(home, cwd, ['--resume', 't-1'])
    await second.until(() => ends(home) === 2, 'missed turn imported')
    await second.until(() => hostedComposerDrawn(second.screen()), 'resumed box')
    expect(blocks(home).map((b) => [b.prompt, b.reply, b.final])).toEqual([['hello', 'you said: hello', true], ['while away', 'missed reply', true]])
    expect(second.screen()).toMatch(/synced 1 turn/)
    second.type('\x04')
    expect(await second.exited).toBe(0)
    const third = host(home, cwd, ['--resume', 't-1'])
    await third.until(() => hostedComposerDrawn(third.screen()), 'third box')
    await sleep(1800)
    expect(records(home).filter((r) => r.t === 'user')).toHaveLength(2)
    expect(blocks(home)).toHaveLength(2)
  })
})
