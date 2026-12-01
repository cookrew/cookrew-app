// LOW DATA IS OFF UNTIL THE PHONE ASKS (path/replica-data-flag.ts).
//
// Owner 2026-12-02: the phone spent 2.22 GB of a 2 GB plan in two days, and the
// replica's ROI tiles dominate. A phone says `?data=low` in the console address
// (or holds localStorage cookrew.replica.data = "low"), and its replica socket
// carries `data=low`; a phone that says nothing keeps today's URL and plan.
import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  REPLICA_DATA_FLAG,
  REPLICA_DATA_PARAM,
  applyReplicaDataParam,
  forgetPageReplicaDataChoice,
  replicaDataLow
} from '../src/renderer/src/path/replica-data-flag'
import { replicaPath } from '../src/renderer/src/replica/replica-line'
import { replicaDataAsked, replicaSocketPath } from '../src/shared/replica-wire'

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

afterEach(() => forgetPageReplicaDataChoice())

describe('the low-data flag (localStorage cookrew.replica.data)', () => {
  it('is named data and stored under cookrew.replica.data', () => {
    expect(REPLICA_DATA_PARAM).toBe('data')
    expect(REPLICA_DATA_FLAG).toBe('cookrew.replica.data')
  })

  it('is off by default: no value, no storage, or storage that throws', () => {
    expect(replicaDataLow(memory())).toBe(false)
    expect(replicaDataLow(null)).toBe(false)
    expect(replicaDataLow(refusing)).toBe(false)
  })

  it('is on only for the exact value "low"', () => {
    expect(replicaDataLow(memory({ [REPLICA_DATA_FLAG]: 'low' }))).toBe(true)
    for (const value of ['high', 'LOW', '1', 'true', '', ' low']) {
      expect(replicaDataLow(memory({ [REPLICA_DATA_FLAG]: value })), value).toBe(false)
    }
  })
})

describe('?data=low / ?data=high from the address', () => {
  it('?data=low persists, comes off the address, and keeps the rest in order', () => {
    const store = memory()
    expect(applyReplicaDataParam('?a=1&data=low&b=2', store)).toBe('?a=1&b=2')
    expect(store.held.get(REPLICA_DATA_FLAG)).toBe('low')
    forgetPageReplicaDataChoice()
    // A later page with a clean address reads it from storage alone.
    expect(replicaDataLow(store)).toBe(true)
  })

  it('?data=high persists the way back to today’s behaviour', () => {
    const store = memory({ [REPLICA_DATA_FLAG]: 'low' })
    expect(applyReplicaDataParam('?data=high', store)).toBe('')
    expect(store.held.get(REPLICA_DATA_FLAG)).toBe('high')
    forgetPageReplicaDataChoice()
    expect(replicaDataLow(store)).toBe(false)
  })

  it('answers null and changes nothing when the parameter is not there', () => {
    const store = memory()
    expect(applyReplicaDataParam('?a=1', store)).toBeNull()
    expect(applyReplicaDataParam('', store)).toBeNull()
    expect(store.held.size).toBe(0)
    expect(replicaDataLow(store)).toBe(false)
  })

  it('another value is taken off the address and changes nothing', () => {
    const store = memory()
    expect(applyReplicaDataParam('?data=medium', store)).toBe('')
    expect(store.held.size).toBe(0)
    expect(replicaDataLow(store)).toBe(false)
  })

  it('holds for this page when storage refuses the write (a private window)', () => {
    expect(applyReplicaDataParam('?data=low', refusing)).toBe('')
    expect(replicaDataLow(refusing)).toBe(true)
    forgetPageReplicaDataChoice()
    expect(replicaDataLow(refusing)).toBe(false)
  })

  it("the page's own ?data=high wins over a stored low even when the write is refused", () => {
    const stored = memory({ [REPLICA_DATA_FLAG]: 'low' })
    const readOnly: Storage = { ...stored, getItem: stored.getItem, setItem: () => { throw new Error('QuotaExceededError') } }
    expect(applyReplicaDataParam('?data=high', readOnly)).toBe('')
    expect(replicaDataLow(readOnly)).toBe(false)
  })
})

describe('the console reads the parameter at boot, before the router', () => {
  const wiring = readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'src', 'console', 'console-wiring.ts'), 'utf8')

  it('applies ?data after ?replica and takes it off the address', () => {
    const replica = wiring.indexOf('applyReplicaParam(')
    const data = wiring.indexOf('applyReplicaDataParam(')
    const router = wiring.indexOf('createConsoleRouter(browserHistoryPort(win))')
    expect(replica).toBeGreaterThan(0)
    expect(data).toBeGreaterThan(replica)
    expect(data).toBeLessThan(router)
    expect(wiring).toMatch(/import \{ applyReplicaDataParam \} from '\.\.\/path\/replica-data-flag'/)
  })
})

describe('the socket the phone opens', () => {
  it('carries data=low beside its encoding and its native promise', () => {
    expect(replicaSocketPath('card 1', 'gzip', true, true)).toBe('/api/browser/card%201/replica?enc=gzip&native=1&data=low')
    expect(replicaSocketPath('card 1', 'plain', false, true)).toBe('/api/browser/card%201/replica?data=low')
    expect(replicaPath('card 1', 'gzip', true, true)).toBe('/api/browser/card%201/replica?enc=gzip&native=1&data=low')
  })

  it('a phone without the flag opens exactly today’s URL', () => {
    expect(replicaSocketPath('card 1', 'gzip', true)).toBe('/api/browser/card%201/replica?enc=gzip&native=1')
    expect(replicaSocketPath('card 1')).toBe('/api/browser/card%201/replica')
    expect(replicaPath('card 1', 'gzip', true)).toBe('/api/browser/card%201/replica?enc=gzip&native=1')
  })

  it('the Mac reads it strictly: only data=low is low, anything else (or nothing: an old phone) is today’s plan', () => {
    expect(replicaDataAsked(new URLSearchParams('token=t&data=low'))).toBe(true)
    expect(replicaDataAsked(new URLSearchParams('token=t&data=LOW'))).toBe(false)
    expect(replicaDataAsked(new URLSearchParams('token=t&data=1'))).toBe(false)
    expect(replicaDataAsked(new URLSearchParams('token=t'))).toBe(false)
  })
})
