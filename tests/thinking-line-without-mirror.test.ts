import { describe, expect, it } from 'vitest'
import { TurnTracker } from '../src/main/turn-tracker'
import { PaneFollower } from '../src/main/pane-follow'
import { mergeActivity, turnViewOf } from '../src/renderer/src/turn-view-model'
import type { TerminalActivity } from '../src/shared/turn'

// OWNER 12-11 (thinking 不更新). A restart drops every mirror, so a working
// Claude agent has only herdr's bare "working" — the chat block said "working"
// and its thinking line never appeared or moved. The pane follower reads the
// running agents' panes, and that read is where the line and the tool come
// from. This walks the whole seam: follower → tracker → merge → view model.

const paneWith = (elapsed: string) =>
  ['  ⏺ Bash(ls)', '    ⎿ ok', '', `✻ Forging… (${elapsed} · ↓ 55.1k tokens)`, '', '❯', '  ⏵⏵ bypass permissions on'].join('\n')

function world() {
  const tracker = new TurnTracker(async () => null)
  const out: TerminalActivity[] = []
  tracker.on('activity', (activity: TerminalActivity) => out.push(activity))
  // What a fresh daemon knows about an agent it has no mirror for.
  tracker.observeBackendPhase('agent', 'thinking', true)
  let pane = paneWith('44m 28s')
  const follower = new PaneFollower({
    candidates: () => tracker.runningWithoutMirror(),
    live: async (ids) => new Set(ids),
    capture: async () => pane,
    publish: (id, text) => tracker.observePane(id, text, true),
    gone: () => {}
  })
  return {
    tracker,
    out,
    follower,
    setPane: (next: string) => (pane = next),
    view: () => turnViewOf(mergeActivity(undefined, out.at(-1)!))
  }
}

describe('the chat thinking line with no mirror', () => {
  it('comes from the pane read, and shows what the agent is doing', async () => {
    const w = world()
    await w.follower.tick()
    expect(w.view().latest).toMatchObject({ text: 'Forging… (44m 28s · ↓ 55.1k tokens)', tone: 'working' })
    expect(w.view().tools.at(-1)).toBe('Bash(ls)')
  })

  it('follows the agent as it moves', async () => {
    const w = world()
    await w.follower.tick()
    w.setPane(paneWith('44m 33s'))
    await w.follower.tick()
    expect(w.view().latest?.text).toBe('Forging… (44m 33s · ↓ 55.1k tokens)')
  })

  it('stays quiet while the pane stands still', async () => {
    const w = world()
    await w.follower.tick()
    const after = w.out.length // the bare backend phase, then the pane read
    await w.follower.tick()
    expect(w.out).toHaveLength(after)
  })
})
