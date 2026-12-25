// The registry must not outlive the thing it describes.
//
// 2026-10-31: Beacon's card read RESTING with a prompt box after its pane was
// gone. `active` only flips on an explicit dismiss/kill/exit event, so a pane
// lost to a herdr restart or a dead login session stays "active" forever
// (Beacon had eight such entries). The card is right to trust the registry —
// the registry is what has to be kept true.
import { describe, expect, it } from 'vitest'
import { staleAgentIds, sweepStaleAgents, type LivenessSweep } from '../src/main/agent-reconcile'
import type { AgentRegistryEntry } from '../src/main/agent-registry'

function entry(id: string, active = true): AgentRegistryEntry {
  return {
    id, name: id, preset: 'Claude Code', command: 'claude', role: null,
    cwd: '/tmp', workspaceId: 'ws', workspaceName: 'Cookrew Dev', orch: false,
    spawnedAt: 1, active, updatedAt: 1
  }
}

describe('staleAgentIds — what is claiming to run and is not', () => {
  it('marks an active entry with no live session', () => {
    expect(staleAgentIds({ entries: [entry('a'), entry('b')], observable: true, live: new Set(['a']) }))
      .toEqual(['b'])
  })

  it('leaves an already-inactive entry alone', () => {
    expect(staleAgentIds({ entries: [entry('a', false)], observable: true, live: new Set() })).toEqual([])
  })

  it('marks nothing when the app cannot see the multiplexer', () => {
    // Blindness is not absence: a dead herdr must not flip the whole fleet to
    // offline while the agents may be running perfectly well.
    expect(staleAgentIds({ entries: [entry('a'), entry('b')], observable: false, live: new Set() })).toEqual([])
  })

  it('never touches an exempt (served) entry', () => {
    expect(
      staleAgentIds({ entries: [entry('a'), entry('b')], observable: true, live: new Set(), exempt: new Set(['a']) })
    ).toEqual(['b'])
  })

  it('is a no-op when everything claims to be running and is', () => {
    expect(staleAgentIds({ entries: [entry('a')], observable: true, live: new Set(['a']) })).toEqual([])
  })
})

// 2026-12-25: the sweep asked herdr for its panes with a child it waited for on the main thread
// (145 ms in the first minute of a run), and took the lenient listing: a herdr that timed out or
// answered nonsense read as "no sessions", and every agent with no PTY here went offline on it.
describe('one liveness sweep', () => {
  const sessionNameFor = (id: string): string => `cookrew-${id}`

  /** A registry the test can change while the listing is on its way. */
  function sweepOver(entries: AgentRegistryEntry[], sessions: LivenessSweep['sessions'], attached: string[] = []) {
    const registry = { entries }
    const sweep: LivenessSweep = {
      entries: () => registry.entries,
      sessions,
      attached: (id) => attached.includes(id),
      sessionNameFor,
      exempt: (e) => e.workspaceId === 'served'
    }
    return { registry, sweep }
  }

  it('marks the agent whose session the multiplexer no longer holds, and no other', async () => {
    const { sweep } = sweepOver(
      [entry('in-a-pane'), entry('gone'), entry('attached'), entry('resting', false), { ...entry('sandbox'), workspaceId: 'served' }],
      async () => new Set([sessionNameFor('in-a-pane')]),
      ['attached']
    )
    expect(await sweepStaleAgents(sweep)).toEqual(['gone'])
  })

  it('marks nothing when the listing could not be read', async () => {
    const { sweep } = sweepOver([entry('a'), entry('b')], async () => {
      throw new Error('herdr pane list failed or malformed')
    })
    await expect(sweepStaleAgents(sweep)).rejects.toThrow('herdr pane list failed or malformed')
  })

  it('a multiplexer that holds no session is an answer: every agent it should hold is gone', async () => {
    const { sweep } = sweepOver([entry('a'), entry('b')], async () => new Set())
    expect(await sweepStaleAgents(sweep)).toEqual(['a', 'b'])
  })

  it('does not judge an agent made while the listing was on its way', async () => {
    let answer: (sessions: ReadonlySet<string>) => void = () => undefined
    const { registry, sweep } = sweepOver([entry('old'), entry('woken', false)], () => new Promise((resolve) => (answer = resolve)))
    const swept = sweepStaleAgents(sweep)
    // The listing was taken before these two had a pane: a new agent, and a resting one woken.
    registry.entries = [entry('old'), entry('woken'), entry('new')]
    answer(new Set())
    expect(await swept).toEqual(['old'])
  })
})
