// THE NATIVE PAGE REPLICA IS OFF UNTIL ASKED FOR (path/replica-flag.ts).
//
// The console's picture view is frozen at 0.6.97; the replica rides beside it
// only on a phone that said `?replica=1` (or has localStorage cookrew.replica
// = "1"). The address parameter mirrors ?rtc-turn: it is taken off the address,
// written so it outlives the page, and held for the page when storage refuses.
import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  REPLICA_FLAG,
  REPLICA_PARAM,
  applyReplicaParam,
  forgetPageReplicaChoice,
  replicaEnabled
} from '../src/renderer/src/path/replica-flag'

const memory = (seed: Record<string, string> = {}): Storage & { held: Map<string, string> } => {
  const held = new Map(Object.entries(seed))
  return {
    held,
    get length() {
      return held.size
    },
    clear: () => held.clear(),
    key: (index: number) => [...held.keys()][index] ?? null,
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key)
  }
}

const refusing: Storage = {
  length: 0,
  clear: () => undefined,
  key: () => null,
  getItem: () => {
    throw new Error('SecurityError')
  },
  setItem: () => {
    throw new Error('QuotaExceededError')
  },
  removeItem: () => undefined
}

afterEach(() => forgetPageReplicaChoice())

describe('the replica flag (localStorage cookrew.replica)', () => {
  // Security audit 2026-12-02: OFF BY DEFAULT on both ends until the final audit
  // (the owner's 2026-11-30 "on by default" is held back meanwhile). Only "1" turns it on.
  it('is off by default: no value, no storage, or storage that throws', () => {
    expect(replicaEnabled(memory())).toBe(false)
    expect(replicaEnabled(null)).toBe(false)
    expect(replicaEnabled(refusing)).toBe(false)
  })

  it('is on only for the exact value "1"', () => {
    expect(replicaEnabled(memory({ [REPLICA_FLAG]: '1' }))).toBe(true)
    for (const value of ['0', 'true', 'yes', '', ' 1']) {
      expect(replicaEnabled(memory({ [REPLICA_FLAG]: value })), value).toBe(false)
    }
  })
})

describe('?replica=1 / ?replica=0 from the address', () => {
  it('is named replica and stored under cookrew.replica', () => {
    expect(REPLICA_PARAM).toBe('replica')
    expect(REPLICA_FLAG).toBe('cookrew.replica')
  })

  it('?replica=1 persists, comes off the address, and keeps the rest in order', () => {
    const store = memory()
    expect(applyReplicaParam('?a=1&replica=1&b=2', store)).toBe('?a=1&b=2')
    expect(store.held.get(REPLICA_FLAG)).toBe('1')
    forgetPageReplicaChoice()
    // A later page with a clean address reads it from storage alone.
    expect(replicaEnabled(store)).toBe(true)
  })

  it('?replica=0 persists the way back to off', () => {
    const store = memory({ [REPLICA_FLAG]: '1' })
    expect(applyReplicaParam('?replica=0', store)).toBe('')
    expect(store.held.get(REPLICA_FLAG)).toBe('0')
    forgetPageReplicaChoice()
    expect(replicaEnabled(store)).toBe(false)
  })

  it('answers null and changes nothing when the parameter is not there', () => {
    const store = memory()
    expect(applyReplicaParam('?a=1', store)).toBeNull()
    expect(applyReplicaParam('', store)).toBeNull()
    expect(store.held.size).toBe(0)
    expect(replicaEnabled(store)).toBe(false)
  })

  it('another value is taken off the address and changes nothing', () => {
    const store = memory()
    expect(applyReplicaParam('?replica=yes', store)).toBe('')
    expect(store.held.size).toBe(0)
    expect(replicaEnabled(store)).toBe(false)
  })

  it('holds for this page when storage refuses the write (a private window); forgotten, it is off again', () => {
    expect(applyReplicaParam('?replica=1', refusing)).toBe('')
    expect(replicaEnabled(refusing)).toBe(true)
    expect(replicaEnabled(null)).toBe(true)
    forgetPageReplicaChoice()
    expect(replicaEnabled(refusing)).toBe(false)
  })

  it("the page's own ?replica=0 wins over a stored 1 even when the write is refused", () => {
    const stored = memory({ [REPLICA_FLAG]: '1' })
    const readOnly: Storage = { ...stored, getItem: stored.getItem, setItem: () => { throw new Error('QuotaExceededError') } }
    expect(applyReplicaParam('?replica=0', readOnly)).toBe('')
    expect(replicaEnabled(readOnly)).toBe(false)
  })
})

describe('the console reads the parameter at boot, beside ?rtc-turn', () => {
  const wiring = readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'src', 'console', 'console-wiring.ts'), 'utf8')

  it('applies ?replica and takes it off the address before the router reads it', () => {
    const applied = wiring.indexOf('applyReplicaParam(')
    const router = wiring.indexOf('createConsoleRouter(browserHistoryPort(win))')
    expect(applied).toBeGreaterThan(0)
    expect(applied).toBeLessThan(router)
    expect(wiring).toMatch(/import \{ applyReplicaParam \} from '\.\.\/path\/replica-flag'/)
  })
})
