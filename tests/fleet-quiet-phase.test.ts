import { describe, expect, it } from 'vitest'
import { phaseOfSilence } from '../src/main/fleet/phase'
import { statefulCards } from '../src/main/fleet/sources'
import type { MonitorInfo } from '../src/shared/monitors'
import type { SubagentInfo } from '../src/shared/subagents'

const NOW = 1_800_000_000_000

const monitor = (extra: Partial<MonitorInfo> = {}): MonitorInfo => ({
  id: 'm1',
  description: 'Invented watch',
  startedAt: NOW - 60_000,
  timeoutMs: null,
  events: 0,
  lastEvent: null,
  lastAt: NOW - 60_000,
  ended: null,
  ...extra
})

const sub = (state: SubagentInfo['state']): SubagentInfo => ({ id: 's1', type: 'general', description: 'x', background: false, state, startedAt: NOW, lastAt: NOW, tokens: 0, latest: '' }) as SubagentInfo

describe('phaseOfSilence (owner 12-06: only an idle card may go offline)', () => {
  it('a card holding live state is never offline', () => {
    expect(phaseOfSilence('offline', true, undefined)).toBe('idle')
    expect(phaseOfSilence('offline', true, 'offline')).toBe('idle')
  })
  it('a card out of a turn rests first', () => {
    expect(phaseOfSilence('offline', false, 'thinking')).toBe('idle')
    expect(phaseOfSilence('offline', false, 'replied')).toBe('idle')
  })
  it('only from idle, or never seen, may it read offline', () => {
    expect(phaseOfSilence('offline', false, 'idle')).toBe('offline')
    expect(phaseOfSilence('offline', false, undefined)).toBe('offline')
  })
  it('any other phase passes through', () => {
    expect(phaseOfSilence('thinking', false, 'offline')).toBe('thinking')
  })
})

describe('statefulCards', () => {
  it('a watching monitor, a background shell or a running subagent holds state', () => {
    const ids = statefulCards(
      { a: [sub('running')], b: [sub('done')] },
      { c: [monitor()], d: [monitor({ kind: 'shell' })], e: [monitor({ ended: 'completed' })], f: [monitor({ timeoutMs: 1000, startedAt: NOW - 3_600_000 })] },
      NOW
    )
    expect([...ids].sort()).toEqual(['a', 'c', 'd'])
  })
})
