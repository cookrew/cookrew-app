// THE SWITCH THAT OUTLIVES A RESTART. An agent running as this user can write any
// file, so a file alone must never turn it on: only what the app's own key sealed.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { native } from './support/native-path'
import { expectMode } from './support/file-mode'
import { ownerSecretPaths } from '../src/main/owner-secrets'
import { sealedSwitchMemory } from '../src/main/remote-switch-memory'
import { confirmSwitchOn, singleConfirm } from '../src/main/remote-switch-confirm'
import { RESTORE_FAST_FOR_MS, RESTORE_FAST_MS, RESTORE_SLOW_MS, restoreSwitchWhenKeyed } from '../src/main/remote-switch-restore'

let dir = ''
let file = ''
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'remote-switch-'))
  file = path.join(dir, 'nested', 'remote-switch')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** Sealing as a keyed reverse: what a file writer cannot do without the key. */
const sealer = (key = 'k', available = true) => ({
  available: () => available,
  seal: (value: string) => Buffer.from(`${key}:${[...value].reverse().join('')}`),
  open: (box: Buffer) => {
    const text = box.toString()
    if (!text.startsWith(`${key}:`)) throw new Error('wrong key')
    return [...text.slice(key.length + 1)].reverse().join('')
  }
})

describe('sealedSwitchMemory', () => {
  it('remembers on, in a file only its owner can read', () => {
    const memory = sealedSwitchMemory(file, sealer())
    expect(memory.read()).toBe(false)
    memory.write(true)
    expect(memory.read()).toBe(true)
    expectMode(file, 0o600)
  })

  it('off leaves nothing behind', () => {
    const memory = sealedSwitchMemory(file, sealer())
    memory.write(true)
    memory.write(false)
    expect(memory.read()).toBe(false)
    expect(existsSync(file)).toBe(false)
  })

  it('off is fine when it was never on', () => {
    expect(() => sealedSwitchMemory(file, sealer()).write(false)).not.toThrow()
  })

  it('a file written by anything else reads as off', () => {
    const memory = sealedSwitchMemory(file, sealer())
    memory.write(true)
    for (const forged of ['on', 'true', '1', '{"on":true}', Buffer.from('on').toString('base64')]) {
      writeFileSync(file, forged)
      expect(memory.read()).toBe(false)
    }
  })

  it('what another key sealed reads as off: a dev run and the packaged app do not share it', () => {
    sealedSwitchMemory(file, sealer('dev')).write(true)
    expect(sealedSwitchMemory(file, sealer('app')).read()).toBe(false)
  })

  it('a sealed value that is not ours reads as off', () => {
    const key = sealer()
    sealedSwitchMemory(file, key).write(true)
    writeFileSync(file, key.seal('something else').toString('base64'))
    expect(sealedSwitchMemory(file, key).read()).toBe(false)
  })

  it('with no key to seal under, it says so rather than writing it in the clear', () => {
    const memory = sealedSwitchMemory(file, sealer('k', false))
    expect(() => memory.write(true)).toThrow()
    expect(existsSync(file)).toBe(false)
    expect(memory.read()).toBe(false)
  })

  it('holds no readable word on disk', () => {
    sealedSwitchMemory(file, sealer()).write(true)
    expect(readFileSync(file, 'utf8')).not.toContain('remote-switch')
  })

  it('a served seat cannot read or copy it', () => {
    const denied = ownerSecretPaths('/Users/me/.cookrew', '/Users/me', 'cookrew', {})
    expect(denied).toContain(native('/Users/me/.cookrew/remote-switch'))
    expect(denied).toContain(native('/Users/me/.cookrew/remote-switch.tmp'))
  })
})

describe('turning it on', () => {
  const deps = (over: Partial<Parameters<typeof confirmSwitchOn>[0]> = {}) => ({ canTouch: () => true, touch: async () => undefined, ask: async () => true, ...over })

  it('takes a finger where there is a sensor: a synthetic click cannot press one', async () => {
    let asked = 0
    expect(await confirmSwitchOn(deps({ ask: async () => { asked += 1; return true } }))).toBe(true)
    expect(asked).toBe(0)
  })

  it('a finger refused is a no, with no second way past it', async () => {
    let asked = 0
    expect(await confirmSwitchOn(deps({ touch: async () => { throw new Error('cancelled') }, ask: async () => { asked += 1; return true } }))).toBe(false)
    expect(asked).toBe(0)
  })

  it('with no sensor it asks in a system dialog, which window input cannot reach', async () => {
    expect(await confirmSwitchOn(deps({ canTouch: () => false }))).toBe(true)
    expect(await confirmSwitchOn(deps({ canTouch: () => false, ask: async () => false }))).toBe(false)
  })

  it('raises one prompt at a time: repeated presses cannot pile them up', async () => {
    let raised = 0
    let answer = (): void => undefined
    const confirm = singleConfirm(deps({ touch: () => new Promise<void>((resolve) => { raised += 1; answer = resolve }) }))
    const first = confirm()
    expect(await confirm()).toBe(false)
    answer()
    expect(await first).toBe(true)
    expect(raised).toBe(1)
  })

  it('the press itself goes through it, before anything changes', () => {
    const main = readFileSync('src/main/index.ts', 'utf8')
    const handler = main.slice(main.indexOf("'use:remote-switch'"))
    expect(handler.indexOf('confirmSwitch()')).toBeGreaterThan(-1)
    expect(handler.indexOf('confirmSwitch()')).toBeLessThan(handler.indexOf('unlockDoor.reopen()'))
    expect(handler.indexOf('confirmSwitch()')).toBeLessThan(handler.indexOf('remoteDesk.setSwitch(on)'))
  })
})

describe('the key that comes after launch', () => {
  it('a kept mark whose key is not here yet is waiting, not off', () => {
    sealedSwitchMemory(file, sealer()).write(true)
    const early = sealedSwitchMemory(file, sealer('k', false))
    expect(early.waiting()).toBe(true)
    expect(sealedSwitchMemory(file, sealer()).waiting()).toBe(false)
  })

  it('nothing kept is not waiting, key or no key', () => {
    expect(sealedSwitchMemory(file, sealer('k', false)).waiting()).toBe(false)
    expect(sealedSwitchMemory(file, sealer()).waiting()).toBe(false)
  })

  /** A clock and timers by hand: each `tick` runs what is due. */
  const clock = () => {
    const state = { at: 0, due: [] as { at: number; run: () => void }[] }
    return {
      now: () => state.at,
      later: (run: () => void, ms: number) => void state.due.push({ at: state.at + ms, run }),
      pending: () => state.due.length,
      tick(ms: number) {
        state.at += ms
        const ready = state.due.filter((timer) => timer.at <= state.at)
        state.due = state.due.filter((timer) => timer.at > state.at)
        for (const timer of ready) timer.run()
      }
    }
  }

  it('turns on when the key arrives, and then stops looking', () => {
    const key = { here: false }
    const live = { ...sealer(), available: () => key.here, open: (box: Buffer) => { if (!key.here) throw new Error('no key yet'); return sealer().open(box) } }
    sealedSwitchMemory(file, sealer()).write(true)
    const memory = sealedSwitchMemory(file, live)
    const time = clock()
    let on = false
    restoreSwitchWhenKeyed({ restore: () => { on = on || memory.read() }, waiting: () => memory.waiting(), now: time.now, later: time.later })
    expect(on).toBe(false)
    time.tick(RESTORE_FAST_MS)
    expect(on).toBe(false)
    key.here = true
    time.tick(RESTORE_FAST_MS)
    expect(on).toBe(true)
    expect(time.pending()).toBe(0)
  })

  it('looks once when the key is there at launch', () => {
    sealedSwitchMemory(file, sealer()).write(true)
    const memory = sealedSwitchMemory(file, sealer())
    const time = clock()
    let reads = 0
    restoreSwitchWhenKeyed({ restore: () => { reads += 1 }, waiting: () => memory.waiting(), now: time.now, later: time.later })
    expect(reads).toBe(1)
    expect(time.pending()).toBe(0)
  })

  it('stops when the mark is gone: off was pressed, or wrong passwords closed the door', () => {
    sealedSwitchMemory(file, sealer()).write(true)
    const memory = sealedSwitchMemory(file, sealer('k', false))
    const time = clock()
    let reads = 0
    restoreSwitchWhenKeyed({ restore: () => { reads += 1 }, waiting: () => memory.waiting(), now: time.now, later: time.later })
    memory.write(false)
    time.tick(RESTORE_FAST_MS)
    expect(time.pending()).toBe(0)
    expect(reads).toBe(2)
  })

  it('a key that stays away is asked for at a slower pace, not given up on', () => {
    sealedSwitchMemory(file, sealer()).write(true)
    const memory = sealedSwitchMemory(file, sealer('k', false))
    const time = clock()
    let reads = 0
    restoreSwitchWhenKeyed({ restore: () => { reads += 1 }, waiting: () => memory.waiting(), now: time.now, later: time.later })
    for (let at = 0; at < RESTORE_FAST_FOR_MS; at += RESTORE_FAST_MS) time.tick(RESTORE_FAST_MS)
    const after = reads
    time.tick(RESTORE_FAST_MS)
    expect(reads).toBe(after)
    time.tick(RESTORE_SLOW_MS)
    expect(reads).toBe(after + 1)
    expect(time.pending()).toBe(1)
  })

  it('the app waits for the key at launch instead of reading once', () => {
    const main = readFileSync('src/main/index.ts', 'utf8')
    expect(main).toContain('restoreSwitchWhenKeyed({')
    expect(main).toContain('waiting: () => switchMemory.waiting()')
  })
})
