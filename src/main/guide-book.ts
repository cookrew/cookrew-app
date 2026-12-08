/**
 * GUIDES (owner 12-08, the Kumomado landing's acceptance piece): an agent calls
 *
 *   cookrew guide "<title>" "<step>" "<step>" …
 *
 * and a card appears in the person's HITL box. Focusing it shows one step in the
 * agent's words with the agent's cursor on the control to use; Next advances, and
 * Done (or the last Next) returns to the agent. One guide per agent at a time: a
 * second replaces the first, because a person walks one thing at a time.
 */

import type { Guide } from '../shared/guide'

export const GUIDE_STEPS_MAX = 12
const STEP_MAX = 200
const TITLE_MAX = 80

export interface GuideBookDeps {
  readonly now?: () => number
  readonly newId: () => string
  /** Told on every change: the HITL box and every phone read the list. */
  readonly changed: () => void
}

export interface GuideBook {
  begin(input: { agentId: string; agentName: string; workspaceId: string; title: string; steps: readonly string[] }): Guide
  /** Move to the next step; the last one ends the guide. Null when there is no such guide. */
  next(id: string): Guide | null
  /** The person is done, early or at the end. */
  finish(id: string): boolean
  list(): Guide[]
  /** The agent went away: its guides go. */
  forgetAgent(agentId: string): void
  stop(): void
}

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()

export function createGuideBook(deps: GuideBookDeps): GuideBook {
  const now = deps.now ?? Date.now
  const live = new Map<string, Guide>()

  const tell = (): void => {
    try { deps.changed() } catch { /* a listener's failure is not the guide's */ }
  }

  return {
    begin(input) {
      const title = oneLine(input.title).slice(0, TITLE_MAX)
      const steps = input.steps.map(oneLine).filter((s) => s.length > 0).slice(0, GUIDE_STEPS_MAX).map((s) => s.slice(0, STEP_MAX))
      if (!title || steps.length === 0) throw new Error('a guide needs a title and at least one step: cookrew guide "<title>" "<step>" "<step>"')
      // One guide per agent: the person walks one thing at a time.
      for (const [id, g] of live) if (g.agentId === input.agentId) live.delete(id)
      const guide: Guide = { id: deps.newId(), title, steps, at: 0, agentId: input.agentId, agentName: input.agentName, workspaceId: input.workspaceId, startedAt: now() }
      live.set(guide.id, guide)
      tell()
      return guide
    },
    next(id) {
      const guide = live.get(id)
      if (!guide) return null
      const at = guide.at + 1
      if (at >= guide.steps.length) {
        live.delete(id)
        tell()
        return null
      }
      const moved = { ...guide, at }
      live.set(id, moved)
      tell()
      return moved
    },
    finish(id) {
      const had = live.delete(id)
      if (had) tell()
      return had
    },
    list: () => [...live.values()].sort((a, b) => a.startedAt - b.startedAt),
    forgetAgent(agentId) {
      let had = false
      for (const [id, g] of live) if (g.agentId === agentId) { live.delete(id); had = true }
      if (had) tell()
    },
    stop: () => live.clear()
  }
}
