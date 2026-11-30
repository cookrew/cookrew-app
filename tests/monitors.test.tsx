// AN AGENT WATCHING (owner, 2026-11-30): Claude's Monitor tool is not a subagent.
// The agent's turn ends while it waits, and each event starts a turn, so an idle
// card with a live monitor is `monitoring · N` in its own colour (tests/monitors.test.tsx).
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { mainSignalsOf } from '../src/main/subagents'
import { liveMonitors } from '../src/shared/monitors'
import { isMonitoring, monitoringWord, waitingWordOf } from '../src/renderer/src/zoom/ink-status'
import { monitorStore, setMonitors } from '../src/renderer/src/monitor-store'
import { InkAvatar } from '../src/renderer/src/zoom/InkAvatar'
import type { MonitorInfo } from '../src/shared/monitors'

const T0 = Date.parse('2026-11-30T04:55:00.000Z')
const at = (s: number): string => new Date(T0 + s * 1000).toISOString()
const j = (o: object): string => JSON.stringify(o)
const launch = (s: number, toolUseId: string, taskId: string, description: string, timeoutMs = 3_600_000): string[] => [
  j({ type: 'assistant', timestamp: at(s), message: { role: 'assistant', content: [{ type: 'tool_use', id: toolUseId, name: 'Monitor', input: { description, timeout_ms: timeoutMs, persistent: false } }] } }),
  j({ type: 'user', timestamp: at(s + 1), toolUseResult: { taskId, timeoutMs, persistent: false }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'Monitor started' }] } })
]
const event = (s: number, taskId: string, said: string): string =>
  j({ type: 'user', timestamp: at(s), origin: { kind: 'task-notification' }, message: { role: 'user', content: `<task-notification>\n<task-id>${taskId}</task-id>\n<summary>Monitor event: "gate"</summary>\n<event>${said}</event>\n</task-notification>` } })
const ended = (s: number, taskId: string, status = 'stopped'): string =>
  j({ type: 'user', timestamp: at(s), origin: { kind: 'task-notification' }, message: { role: 'user', content: `<task-notification>\n<task-id>${taskId}</task-id>\n<status>${status}</status>\n</task-notification>` } })

describe('reading a monitor from the transcript', () => {
  it('knows its description, its events and its end, and keeps other tasks out', () => {
    const lines = [
      ...launch(10, 'toolu_m', 'b6k091', 'release gate on the merged cloud tree'),
      event(40, 'b6k091', '✓ deps (0 s)'),
      event(70, 'b6k091', '✓ typecheck (28 s)'),
      j({ type: 'user', timestamp: at(80), origin: { kind: 'task-notification' }, message: { role: 'user', content: '<task-notification>\n<task-id>a1d3</task-id>\n<status>completed</status>\n</task-notification>' } }),
      ended(100, 'b6k091')
    ]
    const signals = mainSignalsOf(lines)
    const m = signals.monitors.get('b6k091')
    expect(m).toMatchObject({ description: 'release gate on the merged cloud tree', timeoutMs: 3_600_000, events: 2, lastEvent: '✓ typecheck (28 s)', ended: 'stopped' })
    expect(signals.monitors.has('a1d3')).toBe(false)
    // Its end notice also names a finished task, but a monitor is not a subagent.
    expect(signals.notified.has('b6k091')).toBe(false)
    // An expiry arrives as an event; it ends the monitor all the same.
    const expired = mainSignalsOf([...launch(10, 'toolu_m', 'b6k091', 'watch it'), event(40, 'b6k091', '[Monitor expired after 30m with 2 events delivered. Re-arm it if you still need the watch.]')]).monitors.get('b6k091')
    expect(expired).toMatchObject({ ended: 'stopped', events: 1 })
  })

  it('is live until it ends, and only under the process that started it', () => {
    const [m] = [...mainSignalsOf(launch(10, 't', 'tj', 'watch the gate')).monitors.values()]
    expect(liveMonitors([m], null, T0 + 20_000)).toHaveLength(1)
    expect(liveMonitors([m], T0, T0 + 20_000)).toHaveLength(1)
    expect(liveMonitors([m], T0 + 60_000, T0 + 20_000)).toHaveLength(0)
    const endedHere: MonitorInfo = { ...m, ended: 'completed' }
    expect(liveMonitors([endedHere], null, T0 + 20_000)).toHaveLength(0)
    // Past its own timeout (with a minute's grace) it is over, notice or no notice.
    expect(liveMonitors([m], null, m.startedAt + m.timeoutMs! + 59_000)).toHaveLength(1)
    expect(liveMonitors([m], null, m.startedAt + m.timeoutMs! + 61_000)).toHaveLength(0)
    expect(liveMonitors([{ ...m, timeoutMs: null }], null, T0 + 10 * 86_400_000)).toHaveLength(1)
  })
})

describe('the card says it', () => {
  it('monitoring, only while the agent is not working, waiting or off', () => {
    expect(isMonitoring('idle', 1)).toBe(true)
    expect(isMonitoring('done', 2)).toBe(true)
    expect(isMonitoring('working', 1)).toBe(false)
    expect(isMonitoring('waiting', 1)).toBe(false)
    expect(isMonitoring('offline', 1)).toBe(false)
    expect(monitoringWord(1)).toBe('monitoring · 1')
    // With subagents running too, the word says both; the subagents' ink wins the colour.
    expect(waitingWordOf('idle', 3, 1)).toEqual({ word: 'waiting for 3 subagents · 1 monitor', tone: 'delegating' })
    expect(waitingWordOf('idle', 0, 2)).toEqual({ word: 'monitoring · 2', tone: 'monitoring' })
    expect(waitingWordOf('waiting', 0, 1)).toEqual({ word: 'needs you', tone: 'waiting' })
  })

  it('draws the teal watch arc on the face, never with a monitor gone', () => {
    const withWatch = renderToStaticMarkup(<InkAvatar id="relay" preset="claude" status="idle" monitoring={1} />)
    expect(withWatch).toContain('ink-watch')
    expect(renderToStaticMarkup(<InkAvatar id="relay" preset="claude" status="idle" />)).not.toContain('ink-watch')
    expect(renderToStaticMarkup(<InkAvatar id="relay" preset="claude" status="offline" monitoring={1} />)).not.toContain('ink-watch')
  })

  afterEach(() => monitorStore.clear())
  it('the store holds one card\'s live monitors, and an empty list lets go', () => {
    const m: MonitorInfo = { id: 'x', description: 'd', startedAt: T0, timeoutMs: null, events: 0, lastEvent: null, lastAt: T0, ended: null }
    setMonitors('relay', [m])
    expect(monitorStore.get('relay')).toEqual([m])
    setMonitors('relay', [])
    expect(monitorStore.get('relay')).toBeUndefined()
  })
})
