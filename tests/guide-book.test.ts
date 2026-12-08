import { describe, expect, it, vi } from 'vitest'
import { createGuideBook, GUIDE_STEPS_MAX } from '../src/main/guide-book'
import { readGuides } from '../src/shared/guide'

/**
 * A GUIDE: an agent raises a walk-through into the person's HITL box; one step
 * shows at a time, the agent's cursor on it; Next moves on and the last Next ends
 * it, or Done ends it early (owner 12-08: the Kumomado landing's acceptance piece).
 */
function book() {
  const changed = vi.fn()
  let n = 0
  return { book: createGuideBook({ newId: () => `g${++n}`, changed, now: () => 1000 + n }), changed }
}

describe('a guide', () => {
  it('is raised from an agent\'s words, one line a step, and shows its first step', () => {
    const { book: b, changed } = book()
    const g = b.begin({ agentId: 'a1', agentName: 'Atlas', workspaceId: 'w', title: ' Sign in on the phone ', steps: ['Tap Sign in', 'Type the password', '  '] })
    expect(g).toMatchObject({ id: 'g1', title: 'Sign in on the phone', at: 0, steps: ['Tap Sign in', 'Type the password'], agentName: 'Atlas' })
    expect(changed).toHaveBeenCalled()
    expect(b.list()).toHaveLength(1)
  })

  it('walks on Next, ends on the last one, and Done ends it early', () => {
    const { book: b } = book()
    const g = b.begin({ agentId: 'a1', agentName: 'Atlas', workspaceId: 'w', title: 't', steps: ['one', 'two'] })
    expect(b.next(g.id)).toMatchObject({ at: 1 })
    expect(b.next(g.id)).toBeNull()
    expect(b.list()).toEqual([])
    const h = b.begin({ agentId: 'a1', agentName: 'Atlas', workspaceId: 'w', title: 'u', steps: ['one'] })
    expect(b.finish(h.id)).toBe(true)
    expect(b.finish(h.id)).toBe(false)
    expect(b.list()).toEqual([])
  })

  it('keeps one guide per agent, and forgets one whose agent went away', () => {
    const { book: b } = book()
    b.begin({ agentId: 'a1', agentName: 'Atlas', workspaceId: 'w', title: 'first', steps: ['x'] })
    b.begin({ agentId: 'a1', agentName: 'Atlas', workspaceId: 'w', title: 'second', steps: ['y'] })
    expect(b.list().map((g) => g.title)).toEqual(['second'])
    b.begin({ agentId: 'a2', agentName: 'Moss', workspaceId: 'w', title: 'other', steps: ['z'] })
    b.forgetAgent('a1')
    expect(b.list().map((g) => g.agentName)).toEqual(['Moss'])
  })

  it('refuses nothing to walk, and caps the steps', () => {
    const { book: b } = book()
    expect(() => b.begin({ agentId: 'a', agentName: 'A', workspaceId: 'w', title: '', steps: ['x'] })).toThrow('a guide needs a title')
    expect(() => b.begin({ agentId: 'a', agentName: 'A', workspaceId: 'w', title: 't', steps: [] })).toThrow('a guide needs a title')
    const g = b.begin({ agentId: 'a', agentName: 'A', workspaceId: 'w', title: 't', steps: Array.from({ length: 30 }, (_, i) => `s${i}`) })
    expect(g.steps).toHaveLength(GUIDE_STEPS_MAX)
    expect(readGuides({ guides: [g, { id: 3 }, null] })).toEqual([g])
    expect(readGuides('nope')).toEqual([])
  })
})
