// WHAT THE PICKER ASKS OF MAIN (main/use-source-service.ts): a tap makes a
// card in the current workspace, a closed window's card can be pointed at
// something else, and a served workspace is refused before anything is read.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SERVED_USE_REFUSED } from '../src/main/use-commands'
import { MAC_VIEWER } from '../src/shared/remote-access'
import { cleanAgentName } from '../src/shared/agent-name'
import { createUseSourceService, USE_SOURCES_FRESH_MS, USE_SOURCES_LIST_MS, type UseSourceProvider, type UseSourceServiceDeps } from '../src/main/use-source-service'
import type { BrowserNodeData } from '../src/shared/model'
import { blockedSourceList, type UseSourceList } from '../src/shared/use-sources'
import type { UnlockDoor } from '../src/main/remote-unlock'

const list: UseSourceList = {
  state: 'ready',
  windows: [{ id: 'window:41', kind: 'window', title: 'Docs — a very long title that goes on and on and on past what a card can wear in its name', app: 'Safari', address: 'window://Safari?id=41', thumb: null, icon: null, width: 800, height: 600 }],
  screens: [{ id: 'screen:main', kind: 'screen', title: 'Main display', app: null, address: 'screen://main', thumb: null, icon: null, width: 1728, height: 1117 }],
  message: null,
  remote: null,
  windowsNote: null
}
const web: BrowserNodeData = { kind: 'browser', id: 'web', name: 'Web', url: 'https://a.test', position: { x: 0, y: 0 }, size: { width: 720, height: 560 } }
const useCard: BrowserNodeData = { ...web, id: 'use', name: 'Safari', url: 'window://Safari?id=9', tabs: [{ id: 't', url: 'window://Safari?id=9', title: '' }], activeTabId: 't' }

function bed(over: Partial<UseSourceServiceDeps> = {}) {
  let now = 1000
  const provider: UseSourceProvider = { list: vi.fn(async () => list), openSettings: vi.fn(async () => undefined) }
  const added: Array<{ workspaceId: string; card: BrowserNodeData }> = []
  const deps: UseSourceServiceDeps = {
    provider: () => provider,
    servedWorkspace: () => false,
    addCard: (workspaceId, card) => {
      added.push({ workspaceId, card })
      return card
    },
    findCard: (id) => (id === 'web' ? { workspaceId: 'ws', node: web } : id === 'use' ? { workspaceId: 'ws', node: useCard } : null),
    readdress: vi.fn(async (node, url, name) => ({ ...node, url, name })),
    now: () => now,
    newId: () => 'new-id',
    ...over
  }
  return { deps, provider, added, service: createUseSourceService(deps), tick: (ms: number) => (now += ms) }
}

describe('list', () => {
  it('answers the provider', async () => {
    expect(await bed().service.list('ws', MAC_VIEWER)).toEqual({ ok: true, value: list })
  })
  it('asks once while a list is in flight or fresh, again when it is stale', async () => {
    const { service, provider, tick } = bed()
    await Promise.all([service.list('ws', MAC_VIEWER), service.list('ws', MAC_VIEWER)])
    await service.list('ws', MAC_VIEWER)
    expect(provider.list).toHaveBeenCalledTimes(1)
    tick(USE_SOURCES_FRESH_MS + 1)
    await service.list('ws', MAC_VIEWER)
    expect(provider.list).toHaveBeenCalledTimes(2)
  })
  it('a platform with no source says so', async () => {
    const answer = await bed({ provider: () => null }).service.list('ws', MAC_VIEWER)
    expect(answer).toMatchObject({ ok: true, value: { state: 'unavailable', windows: [], screens: [] } })
  })
})

describe('a source that fails', () => {
  const broken: UseSourceProvider = {
    list: async () => Promise.reject(new Error('capturer died')),
    openSettings: async () => Promise.reject(new Error('no such pane'))
  }
  it('answers in words on every verb, and a failed list is not cached', async () => {
    const { service } = bed({ provider: () => broken })
    expect(await service.list('ws', MAC_VIEWER)).toEqual({ ok: false, status: 500, error: 'capturer died' })
    expect(await service.open('ws', { source: 'window:41' }, MAC_VIEWER)).toEqual({ ok: false, status: 500, error: 'capturer died' })
    expect(await service.openSettings('ws', undefined, 'here')).toEqual({ ok: false, status: 500, error: 'no such pane' })
  })
  it('a card that cannot be re-pointed says so', async () => {
    const { service } = bed({ readdress: async () => Promise.reject(new Error('Browser node disappeared')) })
    expect(await service.open('ws', { source: 'screen:main', card: 'use' }, MAC_VIEWER)).toEqual({ ok: false, status: 500, error: 'Browser node disappeared' })
  })
})

describe('a source that never answers', () => {
  afterEach(() => void vi.useRealTimers())

  it('fails at its deadline and is asked again, so one hung capture does not shut the picker until a restart', async () => {
    vi.useFakeTimers()
    const hung: UseSourceProvider = { list: vi.fn(() => new Promise<UseSourceList>(() => undefined)), openSettings: async () => undefined }
    const { service } = bed({ provider: () => hung })
    const first = service.list('ws', MAC_VIEWER)
    await vi.advanceTimersByTimeAsync(USE_SOURCES_LIST_MS + 1)
    expect(await first).toMatchObject({ ok: false, status: 500 })
    const second = service.list('ws', MAC_VIEWER)
    await vi.advanceTimersByTimeAsync(USE_SOURCES_LIST_MS + 1)
    await second
    expect(hung.list).toHaveBeenCalledTimes(2)
  })
})

describe('what changed while the list was being read', () => {
  /** A provider whose list runs `during` before it answers. */
  const reading = (during: () => void): UseSourceProvider => ({
    list: async () => {
      during()
      return list
    },
    openSettings: async () => undefined
  })

  it('a workspace that became served in the wait is refused, and no card is made', async () => {
    let served = false
    const { service, added } = bed({ provider: () => reading(() => (served = true)), servedWorkspace: () => served })
    expect(await service.open('ws', { source: 'screen:main' }, MAC_VIEWER)).toEqual({ ok: false, status: 403, error: SERVED_USE_REFUSED })
    expect(added).toEqual([])
  })

  it('a card deleted in the wait is not found, rather than an ok that changed nothing', async () => {
    let there = true
    const { service, deps } = bed({
      provider: () => reading(() => (there = false)),
      findCard: () => (there ? { workspaceId: 'ws', node: useCard } : null)
    })
    expect(await service.open('ws', { source: 'screen:main', card: 'use' }, MAC_VIEWER)).toMatchObject({ ok: false, status: 404 })
    expect(deps.readdress).not.toHaveBeenCalled()
  })

  it('a tab switched in the wait is the card that gets re-pointed', async () => {
    let node = useCard
    const moved: BrowserNodeData = { ...useCard, activeTabId: 't2', tabs: [...(useCard.tabs ?? []), { id: 't2', url: 'cam://0', title: '' }] }
    const { service, deps } = bed({ provider: () => reading(() => (node = moved)), findCard: () => ({ workspaceId: 'ws', node }) })
    await service.open('ws', { source: 'screen:main', card: 'use' }, MAC_VIEWER)
    expect(deps.readdress).toHaveBeenCalledWith(moved, 'screen://main', 'Main display')
  })
})

describe('open', () => {
  it('makes one browser card in the workspace it was asked for, with the bound address and a name a card can wear', async () => {
    const { service, added } = bed()
    const answer = await service.open('ws', { source: 'window:41' }, MAC_VIEWER)
    expect(answer.ok).toBe(true)
    expect(added).toHaveLength(1)
    expect(added[0].workspaceId).toBe('ws')
    const { card } = added[0]
    expect(card).toMatchObject({ kind: 'browser', id: 'new-id', url: 'window://Safari?id=41', tabs: [{ url: 'window://Safari?id=41' }] })
    expect(card.activeTabId).toBe(card.tabs?.[0].id)
    expect(card.name.length).toBeLessThanOrEqual(60)
    expect(card.name.startsWith('Safari — Docs')).toBe(true)
  })

  it('a card made here wears a name a rename would allow: a title is whatever the app says', async () => {
    const rude: UseSourceProvider = {
      list: async () => ({ ...list, windows: [{ ...list.windows[0], title: 'Docs\tsecond\u0007 line', app: 'Safari' }] }),
      openSettings: async () => undefined
    }
    const { service, added } = bed({ provider: () => rude })
    await service.open('ws', { source: 'window:41' }, MAC_VIEWER)
    expect(added[0].card.name).toBe(cleanAgentName(added[0].card.name))
    expect(added[0].card.name).not.toMatch(/[\u0000-\u001f]/)
  })

  it('a display is named for itself', async () => {
    const { service, added } = bed()
    await service.open('ws', { source: 'screen:main' }, MAC_VIEWER)
    expect(added[0].card).toMatchObject({ name: 'Main display', url: 'screen://main' })
  })

  it('takes only source ids: an address, a path or a script is refused before anything is read', async () => {
    const { service, provider, added } = bed()
    for (const source of ['window://Safari', 'window:abc', 'screen:', 'file:///etc/passwd', '', 5, null]) {
      expect(await service.open('ws', { source } as never, MAC_VIEWER), String(source)).toMatchObject({ ok: false, status: 400 })
    }
    expect(provider.list).not.toHaveBeenCalled()
    expect(added).toEqual([])
  })

  it('a window no longer listed is a 404 that says only that: it may be minimised, not closed', async () => {
    const { service, added } = bed()
    const answer = await service.open('ws', { source: 'window:77' }, MAC_VIEWER)
    expect(answer).toMatchObject({ ok: false, status: 404, error: 'That window is no longer in the list — pick another' })
    expect(added).toEqual([])
  })

  it('refuses when there is nothing to read: the grant is missing', async () => {
    const provider: UseSourceProvider = {
      list: async () => ({ ...list, state: 'unavailable', windows: [], screens: [], message: 'Screen Recording is off' }),
      openSettings: async () => undefined
    }
    expect(await bed({ provider: () => provider }).service.open('ws', { source: 'window:41' }, MAC_VIEWER)).toMatchObject({ ok: false, status: 409, error: 'Screen Recording is off' })
  })
})

describe('open onto an existing card (the window closed)', () => {
  it('re-addresses the use card in place and makes no new one', async () => {
    const { service, deps, added } = bed()
    const answer = await service.open('ws', { source: 'screen:main', card: 'use' }, MAC_VIEWER)
    expect(answer).toMatchObject({ ok: true, value: { card: { id: 'use', url: 'screen://main', name: 'Main display' } } })
    expect(deps.readdress).toHaveBeenCalledWith(useCard, 'screen://main', 'Main display')
    expect(added).toEqual([])
  })
  it('will not turn a web card into a screen', async () => {
    const { service, deps } = bed()
    expect(await service.open('ws', { source: 'screen:main', card: 'web' }, MAC_VIEWER)).toMatchObject({ ok: false, status: 400 })
    expect(deps.readdress).not.toHaveBeenCalled()
  })
  it('a card outside this workspace is not found, and neither is an unknown one', async () => {
    const { service } = bed()
    expect(await service.open('other', { source: 'screen:main', card: 'use' }, MAC_VIEWER)).toMatchObject({ ok: false, status: 404 })
    expect(await service.open('ws', { source: 'screen:main', card: 'nope' }, MAC_VIEWER)).toMatchObject({ ok: false, status: 404 })
  })
})

describe('a served workspace', () => {
  const served = (): ReturnType<typeof bed> => bed({ servedWorkspace: (id) => id === 'served' })

  it('cannot list: refused in the served words, and the provider is never asked', async () => {
    const { service, provider } = served()
    expect(await service.list('served', MAC_VIEWER)).toEqual({ ok: false, status: 403, error: SERVED_USE_REFUSED })
    expect(provider.list).not.toHaveBeenCalled()
  })
  it('cannot open, or point a card at anything', async () => {
    const { service, provider, added, deps } = served()
    expect(await service.open('served', { source: 'screen:main' }, MAC_VIEWER)).toEqual({ ok: false, status: 403, error: SERVED_USE_REFUSED })
    expect(await service.open('served', { source: 'screen:main', card: 'use' }, MAC_VIEWER)).toEqual({ ok: false, status: 403, error: SERVED_USE_REFUSED })
    expect(provider.list).not.toHaveBeenCalled()
    expect(added).toEqual([])
    expect(deps.readdress).not.toHaveBeenCalled()
  })
  it('cannot reach a card in a served workspace from outside it either', async () => {
    const { service, deps } = bed({ servedWorkspace: (id) => id === 'ws' })
    expect(await service.open('elsewhere', { source: 'screen:main', card: 'use' }, MAC_VIEWER)).toEqual({ ok: false, status: 403, error: SERVED_USE_REFUSED })
    expect(deps.readdress).not.toHaveBeenCalled()
  })
  it('cannot pop the settings page on the owner\'s Mac', async () => {
    const { service, provider } = served()
    expect(await service.openSettings('served', undefined, 'here')).toEqual({ ok: false, status: 403, error: SERVED_USE_REFUSED })
    expect(provider.openSettings).not.toHaveBeenCalled()
  })
  it('the cached list of an owner workspace is not an answer for a served one', async () => {
    const { service } = served()
    await service.list('ws', MAC_VIEWER)
    expect((await service.list('served', MAC_VIEWER)).ok).toBe(false)
  })
})

describe('phone-shaped window picks', () => {
  const who = { key: 'device:phone', name: 'Phone', here: false }
  const phoneScreen = { width: 393, height: 852, dpr: 3 }
  const setup = () => {
    const open = vi.fn(async (_ask, allowed, create) => {
      if (!(await allowed())) throw new Error('Remote control is off')
      return create()
    })
    const desk = { picturesRefused: () => null, blocked: async () => null, inputRefusal: () => null }
    return { ...bed({ phoneScreen: { open }, desk, phoneViewerActive: () => true } as unknown as Partial<UseSourceServiceDeps>), open, desk }
  }

  it('advertises the option only to an individually paired viewer and creates a dedicated leased window', async () => {
    const { service, open } = setup()
    expect(await service.list('ws', who)).toMatchObject({ value: { phoneScreen: true } })
    expect(await service.list('ws', MAC_VIEWER)).toEqual({ ok: true, value: list })
    const result = await service.open('ws', { source: 'window:41', phoneScreen }, who)
    expect(result).toMatchObject({ ok: true, value: { card: { url: 'window://Safari?id=41&phone=1' } } })
    expect(open).toHaveBeenCalledOnce()
  })

  it('rejects invalid dimensions, displays, and shared credentials without creating a display or fallback card', async () => {
    const { service, open, added } = setup()
    for (const request of [
      { source: 'window:41', phoneScreen: { ...phoneScreen, width: -1 } },
      { source: 'screen:main', phoneScreen },
      { source: 'window:41', phoneScreen, card: 'use' }
    ]) expect(await service.open('ws', request, who)).toMatchObject({ ok: false })
    expect(await service.open('ws', { source: 'window:41', phoneScreen }, { ...who, key: 'root' })).toMatchObject({ ok: false })
    expect(open).not.toHaveBeenCalled()
    expect(added).toHaveLength(0)
  })
})

describe('the remote desktop on the same service', () => {
  const lockedList = blockedSourceList({
    id: 'locked', platform: 'darwin', then: null, detail: null, lastSeenAt: null, until: null, waiting: false,
    build: { settingsName: 'Cookrew', sourceBuild: false, restart: 'self', agents: 'keep' }
  })
  const viewer = { key: 'phone', name: 'Phone', here: false }
  const unlockedDoor = (): UnlockDoor => ({
    begin: async () => ({ ok: false, outcome: 'not-locked', error: 'This Mac is not locked.' }),
    unlock: async () => ({ ok: true, outcome: 'unlocked' }),
    forget: () => false,
    reopen: () => undefined
  })

  it('offers sources and opens the chosen card immediately after the Mac unlocks', async () => {
    const { service, provider } = bed({ unlock: unlockedDoor() })
    vi.mocked(provider.list).mockResolvedValueOnce(lockedList)
    expect(await service.list('ws', viewer)).toEqual({ ok: true, value: lockedList })
    await service.unlock('ws', 'sealed', viewer)
    expect(await service.list('ws', viewer)).toEqual({ ok: true, value: list })
    expect(await service.open('ws', { source: 'screen:main' }, viewer)).toMatchObject({ ok: true, value: { card: { url: 'screen://main' } } })
  })

  it('keeps a pre-unlock capture in flight from replacing the fresh source list', async () => {
    const { service, provider } = bed({ unlock: unlockedDoor() })
    let finishLocked = (_value: UseSourceList): void => undefined
    vi.mocked(provider.list).mockImplementationOnce(() => new Promise((resolve) => { finishLocked = resolve }))
    const before = service.list('ws', viewer)
    await service.unlockBegin('ws', viewer)
    const after = service.list('ws', viewer)
    finishLocked(lockedList)
    await before
    expect(await after).toEqual({ ok: true, value: list })
    expect(await service.list('ws', viewer)).toEqual({ ok: true, value: list })
  })

  it('one tap on a screen already open reopens that card, not another copy', async () => {
    const open: BrowserNodeData = { ...useCard, id: 'screen-card', url: 'screen://main' }
    const { service, added } = bed({ cardAt: (_ws, url) => (url === 'screen://main' ? open : null) })
    expect(await service.open('ws', { source: 'screen:main' }, MAC_VIEWER)).toMatchObject({ ok: true, value: { card: { id: 'screen-card' } } })
    expect(added).toEqual([])
  })

  it('a new address still makes its card', async () => {
    const { service, added } = bed({ cardAt: () => null })
    await service.open('ws', { source: 'screen:main' }, MAC_VIEWER)
    expect(added).toHaveLength(1)
  })

  it('pointing a card at something else ends control of what it showed', async () => {
    const endControl = vi.fn()
    const { service } = bed({ desk: { endControl, picturesRefused: () => null } as never })
    await service.open('ws', { source: 'screen:main', card: 'use' }, MAC_VIEWER)
    expect(endControl).toHaveBeenCalledWith('use', expect.objectContaining({ here: true }))
  })

  it('with no desk on this machine, nothing is granted and the answer says so', async () => {
    const { service } = bed()
    expect(await service.control('ws', { card: 'use', on: true }, { key: 'k', name: 'n', here: false })).toMatchObject({ ok: false, status: 503 })
    expect(await service.restart('ws', { key: 'k', name: 'n', here: false })).toMatchObject({ ok: false, status: 503 })
    expect(await service.access('ws', 'away')).toMatchObject({ ok: false, status: 503 })
  })

  it('a credential nobody named is the shared pairing token, and says so', () => {
    expect(bed().service.whoIs('anything')).toEqual({ key: 'root', name: 'A paired device', here: false })
  })
})
