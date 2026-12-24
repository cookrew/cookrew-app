import { describe, expect, it } from 'vitest'
import { createMomentTracker } from '../src/main/hitl-moments'
import { createNotifier, type MomentNote, type ShownNote } from '../src/main/notifier'

const reply = (agentId: string): MomentNote => ({ kind: 'reply', agentId, name: agentId, workspaceId: 'w1', workspaceName: 'Site' })
const item = (itemId: string, asks?: { agent: string; reason: string }): MomentNote => ({
  kind: 'artifact', itemId, itemKind: 'browser', made: false, title: 'Page', workspaceId: 'w1', workspaceName: 'Site', ...(asks ? { asks } : {})
})

function rig() {
  const shown: ShownNote[] = []
  const closed: string[] = []
  const n = createNotifier({
    show: (note) => (shown.push(note), { close: () => void closed.push(note.key) }),
    enabled: () => true,
    served: (id) => id === 'served'
  })
  return { n, shown, closed, titles: () => shown.map((s) => s.title) }
}

describe('a notification for everything that enters the capsule', () => {
  it('shows every reply, however many in a minute and however often', () => {
    const { n, titles } = rig()
    for (const id of ['a', 'b', 'c', 'd', 'e', 'a']) n.notify(reply(id))
    expect(titles()).toEqual(['a replied', 'b replied', 'c replied', 'd replied', 'e replied', 'a replied'])
  })

  it('shows an artifact as it enters, not each change while it is there, and again once it left', () => {
    const { n, shown, closed } = rig()
    n.notify(item('i'))
    n.notify(item('i'))
    n.clear() // the window came to the front: the capsule still holds it
    n.notify(item('i'))
    expect(shown).toHaveLength(1)
    expect(closed).toEqual(['item:i'])
    n.notify(item('i', { agent: 'Atlas', reason: 'sign in' }))
    expect(shown).toHaveLength(2)
    n.settleItem('i')
    n.notify(item('i'))
    expect(shown).toHaveLength(3)
  })

  it('opens the card it told of until that is over', () => {
    const { n } = rig()
    n.notify(reply('a'))
    n.notify({ ...item('i'), machine: { id: 'm2', name: 'Studio' } } as MomentNote)
    expect(n.target('agent:a')).toEqual({ kind: 'agent', id: 'a', workspaceId: 'w1' })
    expect(n.target('item:remote:m2:i')).toEqual({ kind: 'item', id: 'i', workspaceId: 'w1', machineId: 'm2' })
    n.settle('a')
    expect(n.target('agent:a')).toBeNull()
  })
})

describe('when a reply is news', () => {
  const run = (...phases: ('thinking' | 'waiting' | 'idle' | 'replied')[]) => {
    const m = createMomentTracker()
    return phases.map((p) => m.observe('a', p))
  }
  it('is each finished turn, one that fell quiet before its file closed it too', () => {
    expect(run('thinking', 'replied', 'thinking', 'replied')).toEqual([null, 'reply', 'settled', 'reply'])
    expect(run('thinking', 'idle', 'replied')).toEqual([null, null, 'reply'])
  })
  it('is not what stood before: a boot, or a history read late', () => {
    expect(run('replied')).toEqual([null])
    expect(run('idle', 'replied')).toEqual([null, null])
    expect(run('thinking', 'replied', 'idle', 'replied')).toEqual([null, 'reply', 'settled', null])
  })
})
