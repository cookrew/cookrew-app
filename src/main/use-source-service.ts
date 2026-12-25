import { randomUUID } from 'node:crypto'
import { activeBrowserTab, type BrowserNodeData } from '../shared/model'
import { parseUseUrl, useUrl } from '../shared/use-url'
import { MAC_VIEWER, type RemoteAccess, type RemoteAnswer, type RemoteState, type RemoteWhere, type ViewerWho } from '../shared/remote-access'
import { cardNameOf, emptySourceList, isUseSourceId, type UseSource, type UseSourceCard, type UseSourceList } from '../shared/use-sources'
import { withDeadline } from './pixel-instance'
import type { RemoteDesk, SettingsPane } from './remote-desk'
import type { UnlockDoor } from './remote-unlock'
import type { UnlockAnswer, UnlockBegin, UnlockRoad } from '../shared/remote-unlock'
import { parsePhoneViewport, type PhoneViewport } from '../shared/phone-screen'
import type { PhoneWindowSession } from './phone-window-session'
import { servedUseRefusal } from './use-commands'

/**
 * WHAT THE PICKER ASKS OF MAIN: ONE SERVICE BEHIND THE IPC AND THE HTTP ROUTES.
 *
 * The served gate lives here, ahead of everything, so a route cannot forget
 * it: a workspace a caller's session runs in is refused before the provider
 * is asked, and that refusal is the same servedUseRefusal the CLI goes
 * through. A card is checked by the workspace it sits in, not only the one
 * the request named.
 *
 * Listing is a capture of every window, so a list is shared while it is in
 * flight and for a moment after. A tap looks its source up in a list the
 * sheet may have shown a while ago; if the window closed since, the card
 * would say so at once anyway, so the longer window costs nothing.
 *
 * A tap makes a card with no input of its own: whether a use takes input is
 * the device's decision (screen-device.ts) and this adds no way around it.
 *
 * The remote desk's own asks come through here for the same reason: the
 * state, Take control and the settings jump all answer behind this one gate.
 * The machine switch is not among them. It has no route, on purpose.
 */

export const USE_SOURCES_FRESH_MS = 2_000
/** Past the capturer's own deadline: a hung read must fail, or every later ask joins it. */
export const USE_SOURCES_LIST_MS = 12_000
const PICK_FRESH_MS = 30_000
/** A sealed password is a few hundred bytes; anything far past that is not one. */
const UNLOCK_WIRE_MAX = 4096

export interface UseSourceProvider {
  list(): Promise<UseSourceList>
  openSettings(pane: SettingsPane): Promise<void>
}

export interface UseSourceServiceDeps {
  /** Null on a platform with no screen source. */
  provider(): UseSourceProvider | null
  /** A caller's session runs in this workspace. */
  servedWorkspace(workspaceId: string): boolean
  addCard(workspaceId: string, card: BrowserNodeData): BrowserNodeData
  findCard(id: string): { readonly workspaceId: string; readonly node: BrowserNodeData } | null
  /** Point the card at this address under this name, and let its old device go. */
  readdress(node: BrowserNodeData, url: string, name: string): Promise<BrowserNodeData>
  /** A card of this workspace already showing this address: one tap reopens it, not another copy. */
  cardAt?(workspaceId: string, url: string): BrowserNodeData | null
  /** The device of a card of another machine's screen (machine-screen-device.ts): its control is asked there. */
  machineCard?(card: string): { setControl(who: ViewerWho, on: boolean): Promise<RemoteAnswer> } | null
  /** Absent: this machine has no desk, and everything asked of it is refused. */
  desk?: RemoteDesk
  unlock?: UnlockDoor
  phoneScreen?: Pick<PhoneWindowSession, 'open' | 'end'>
  phoneViewerActive?(who: ViewerWho): boolean
  phoneWindowReserved?(id: number): boolean
  /** Who a presented credential is. */
  who?(credential: string | null): ViewerWho
  now?: () => number
  newId?: () => string
}

export type UseSourceAnswer<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly status: number; readonly error: string; readonly state?: RemoteState }

export interface UseSourceService {
  /** `who` asked: every thumbnail in a list is a picture of the screen. */
  list(workspaceId: string, who: ViewerWho): Promise<UseSourceAnswer<UseSourceList>>
  /** `pick` is whatever the client sent. */
  open(workspaceId: string, pick: unknown, who: ViewerWho): Promise<UseSourceAnswer<{ card: UseSourceCard }>>
  /** `where` is which side of the glass asked: away, the jump is remembered and answered when it is done. */
  openSettings(workspaceId: string, pane: unknown, where: RemoteWhere): Promise<UseSourceAnswer<null>>
  access(workspaceId: string, where: RemoteWhere): Promise<UseSourceAnswer<RemoteAccess>>
  /** `ask` is whatever the client sent: `{ card, on }`. */
  control(workspaceId: string, ask: unknown, who: ViewerWho): Promise<UseSourceAnswer<null>>
  restart(workspaceId: string, who: ViewerWho): Promise<UseSourceAnswer<null>>
  wake(workspaceId: string, who: ViewerWho): Promise<UseSourceAnswer<null>>
  /** `road`: how the request came (seal-proof.ts · sealedV2Of); a remembered password works on a v2 road only. */
  unlockBegin(workspaceId: string, who: ViewerWho, road?: UnlockRoad): Promise<UseSourceAnswer<UnlockBegin>>
  unlock(workspaceId: string, wire: unknown, who: ViewerWho, road?: UnlockRoad): Promise<UseSourceAnswer<UnlockAnswer>>
  /** The page's own Forget of a remembered password: its id goes. */
  unlockForget(workspaceId: string, id: unknown, who: ViewerWho, road?: UnlockRoad): Promise<UseSourceAnswer<{ ok: true; forgotten: boolean }>>
  whoIs(credential: string | null): ViewerWho
}

export const NO_SOURCE = 'This machine has no way to share a window or a screen yet'
export const NO_DESK = 'This machine has no remote desktop to ask'
/** A credential with no name of its own: the global pairing token, which any paired device may hold. */
const SOME_DEVICE: ViewerWho = { key: 'root', name: 'A paired device', here: false }
/** Not "closed": a window that left the list may be minimised, or on another Space. */
export const NOT_LISTED = 'That window is no longer in the list — pick another'
const refused = (status: number, error: string): { ok: false; status: number; error: string } => ({ ok: false, status, error })

const cardOf = (source: UseSource, id: string, tabId: string): BrowserNodeData => ({
  kind: 'browser',
  id,
  name: cardNameOf(source),
  url: source.address,
  tabs: [{ id: tabId, url: source.address, title: '' }],
  activeTabId: tabId,
  position: { x: 0, y: 0 },
  size: { width: 720, height: 560 }
})

const parsePane = (pane: unknown): SettingsPane | null => (pane === undefined || pane === 'screen' ? 'screen' : pane === 'accessibility' ? 'accessibility' : null)

const parseControl = (ask: unknown): { card: string; on: boolean; endSession: boolean } | null => {
  if (typeof ask !== 'object' || ask === null) return null
  const { card, on, endSession } = ask as { card?: unknown; on?: unknown; endSession?: unknown }
  if (endSession !== undefined && (endSession !== true || on !== false)) return null
  return typeof card === 'string' && card.length > 0 && card.length <= 128 && typeof on === 'boolean' ? { card, on, endSession: endSession === true } : null
}

const parsePick = (pick: unknown): { source: string; card: string | null; phoneScreen: PhoneViewport | null } | null => {
  if (typeof pick !== 'object' || pick === null) return null
  const { source, card, phoneScreen } = pick as { source?: unknown; card?: unknown; phoneScreen?: unknown }
  if (!isUseSourceId(source)) return null
  if (card !== undefined && (typeof card !== 'string' || card.length === 0 || card.length > 128)) return null
  const viewport = phoneScreen === undefined ? null : parsePhoneViewport(phoneScreen)
  if (phoneScreen !== undefined && (!viewport || card !== undefined || !source.startsWith('window:'))) return null
  return { source, card: card ?? null, phoneScreen: viewport }
}

const summary = (card: BrowserNodeData): UseSourceCard => ({ id: card.id, name: card.name, url: card.url })

/** A source that fails is an answer in words, on every route: nothing here rejects. */
const answering = async <T>(work: () => Promise<UseSourceAnswer<T>>): Promise<UseSourceAnswer<T>> => {
  try {
    return await work()
  } catch (error) {
    return refused(500, error instanceof Error ? error.message : String(error))
  }
}

export function createUseSourceService(deps: UseSourceServiceDeps): UseSourceService {
  const now = deps.now ?? Date.now
  const newId = deps.newId ?? randomUUID
  let inFlight: Promise<UseSourceList> | null = null
  let last: { at: number; list: UseSourceList } | null = null

  const gate = (workspaceId: string): string | null =>
    deps.servedWorkspace(workspaceId) ? servedUseRefusal(['sources'], () => []) : null

  const read = (freshMs: number): Promise<UseSourceList> => {
    if (last && now() - last.at < freshMs) return Promise.resolve(last.list)
    if (inFlight) return inFlight
    const provider = deps.provider()
    if (!provider) return Promise.resolve(emptySourceList('unavailable', NO_SOURCE))
    const reading = withDeadline(provider.list(), USE_SOURCES_LIST_MS, "this machine's screen").then((list) => {
      if (inFlight === reading) last = { at: now(), list }
      return list
    }).finally(() => {
      if (inFlight === reading) inFlight = null
    })
    inFlight = reading
    return reading
  }

  // The picker re-reads as soon as unlock finishes. Discard any capture that
  // started before the session was available, including one still in flight.
  const invalidateSources = (): void => {
    last = null
    inFlight = null
  }

  /** The card a pick points at, or the reason it may not be touched. */
  const targetCard = (workspaceId: string, id: string): BrowserNodeData | { status: number; error: string } => {
    const found = deps.findCard(id)
    if (!found) return { status: 404, error: 'That card is not in this workspace' }
    const refusal = gate(found.workspaceId)
    if (refusal) return { status: 403, error: refusal }
    if (found.workspaceId !== workspaceId) return { status: 404, error: 'That card is not in this workspace' }
    if (!parseUseUrl(activeBrowserTab(found.node).url)) return { status: 400, error: 'That card shows a web page, not a screen' }
    return found.node
  }

  /** What may be done right now: asked again after any wait, because a wait is when this changes. */
  const standing = (workspaceId: string, cardId: string | null): { card: BrowserNodeData | null } | { status: number; error: string } => {
    const refusal = gate(workspaceId)
    if (refusal) return { status: 403, error: refusal }
    if (cardId === null) return { card: null }
    const card = targetCard(workspaceId, cardId)
    return 'error' in card ? card : { card }
  }

  const supportsPhoneScreen = (who: ViewerWho): boolean => Boolean(deps.phoneScreen && !who.here &&
    who.key.startsWith('device:') && deps.phoneViewerActive?.(who))

  const reserved = (source: UseSource): boolean => source.kind === 'window' &&
    deps.phoneWindowReserved?.(Number(source.id.slice('window:'.length))) === true

  const openPhoneScreen = async (workspaceId: string, source: UseSource, viewport: PhoneViewport, who: ViewerWho): Promise<UseSourceAnswer<{ card: UseSourceCard }>> => {
    const target = parseUseUrl(source.address)
    if (!deps.phoneScreen || !supportsPhoneScreen(who) || target?.kind !== 'window' || !target.windowId) {
      return refused(403, 'Phone screen requires a Mac, an individually paired device, and a window.')
    }
    const desk = deps.desk
    if (!desk) return refused(503, NO_DESK)
    const blocked = desk.inputRefusal()
    if (blocked) return refused(409, blocked)
    const card = cardOf({ ...source, address: useUrl({ ...target, phoneScreen: true }) }, newId(), newId())
    const mayMove = (): boolean => supportsPhoneScreen(who) && !gate(workspaceId) &&
      !desk.picturesRefused(who) && !desk.inputRefusal()
    const allowed = async (): Promise<boolean> => mayMove() && !(await desk.blocked()) && mayMove()
    try {
      const added = await deps.phoneScreen.open({ workspace: workspaceId, card: card.id, who, windowId: target.windowId, app: target.name, viewport },
        allowed, () => deps.addCard(workspaceId, card))
      invalidateSources()
      return { ok: true, value: { card: summary(added) } }
    } catch (error) {
      return refused(409, error instanceof Error ? error.message : 'Could not fit this window to your phone.')
    }
  }

  return {
    list: (workspaceId, who) =>
      answering(async () => {
        const refusal = gate(workspaceId)
        if (refusal) return refused(403, refusal)
        const held = deps.desk?.picturesRefused(who) ?? null
        if (held) return refused(409, held)
        const readList = await read(USE_SOURCES_FRESH_MS)
        const windows = readList.windows.filter((row) => !reserved(row))
        const list = windows.length === readList.windows.length ? readList : { ...readList, windows }
        return { ok: true, value: supportsPhoneScreen(who) && list.state === 'ready' ? { ...list, phoneScreen: true } : list }
      }),

    open: (workspaceId, raw, who) =>
      answering(async () => {
        const refusal = gate(workspaceId)
        if (refusal) return refused(403, refusal)
        const held = deps.desk?.picturesRefused(who) ?? null
        if (held) return refused(409, held)
        const pick = parsePick(raw)
        if (!pick) return refused(400, 'Pick a window or a screen from the list')
        const before = standing(workspaceId, pick.card)
        if ('error' in before) return refused(before.status, before.error)
        const list = await read(PICK_FRESH_MS)
        const now = standing(workspaceId, pick.card)
        if ('error' in now) return refused(now.status, now.error)
        if (list.state !== 'ready') return refused(409, list.message ?? NO_SOURCE)
        const source = [...list.windows, ...list.screens].find((s) => s.id === pick.source)
        if (!source || reserved(source)) return refused(404, NOT_LISTED)
        if (pick.phoneScreen) return openPhoneScreen(workspaceId, source, pick.phoneScreen, who)
        if (now.card) {
          // What control was given over is not what this card will show.
          deps.desk?.endControl(now.card.id, MAC_VIEWER)
          return { ok: true, value: { card: summary(await deps.readdress(now.card, source.address, cardNameOf(source))) } }
        }
        const open = deps.cardAt?.(workspaceId, source.address) ?? null
        return { ok: true, value: { card: summary(open ?? deps.addCard(workspaceId, cardOf(source, newId(), newId()))) } }
      }),

    openSettings: (workspaceId, raw, where) =>
      answering(async () => {
        const refusal = gate(workspaceId)
        if (refusal) return refused(403, refusal)
        const pane = parsePane(raw)
        if (!pane) return refused(400, 'There is no such settings page')
        if (!deps.desk) {
          await deps.provider()?.openSettings(pane)
          return { ok: true, value: null }
        }
        const answer = await deps.desk.openSettings(pane, where)
        return answer.ok ? { ok: true, value: null } : refused(409, answer.error)
      }),

    access: (workspaceId, where) =>
      answering(async () => {
        const refusal = gate(workspaceId)
        if (refusal) return refused(403, refusal)
        if (!deps.desk) return refused(503, NO_DESK)
        return { ok: true, value: await deps.desk.access(where) }
      }),

    control: (workspaceId, raw, who) =>
      answering(async () => {
        const refusal = gate(workspaceId)
        if (refusal) return refused(403, refusal)
        const ask = parseControl(raw)
        if (!ask) return refused(400, 'Say which card, and on or off')
        const card = targetCard(workspaceId, ask.card)
        if ('error' in card) return refused(card.status, card.error)
        if (parseUseUrl(activeBrowserTab(card).url)?.use !== 'computer') return refused(400, 'That card is not a computer screen')
        if (parseUseUrl(activeBrowserTab(card).url)?.machine !== undefined) {
          // Another machine's screen: that machine gives the control, never this one's desk.
          const there = deps.machineCard?.(ask.card) ?? null
          if (there === null) return refused(409, 'That screen is not connected: open its card first')
          const given = await there.setControl(who, ask.on)
          return given.ok ? { ok: true, value: null } : refused(409, given.error)
        }
        if (!deps.desk) return refused(503, NO_DESK)
        if (!ask.on) {
          deps.desk.endControl(ask.card, who)
          if (ask.endSession) await deps.phoneScreen?.end({ card: ask.card, who })
          return { ok: true, value: null }
        }
        const answer = await deps.desk.takeControl(ask.card, who)
        return answer.ok ? { ok: true, value: null } : { ...refused(409, answer.error), ...(answer.state ? { state: answer.state } : {}) }
      }),

    restart: (workspaceId, who) =>
      answering(async () => {
        const refusal = gate(workspaceId)
        if (refusal) return refused(403, refusal)
        if (!deps.desk) return refused(503, NO_DESK)
        const answer = await deps.desk.restart(who)
        return answer.ok ? { ok: true, value: null } : refused(409, answer.error)
      }),

    wake: (workspaceId, who) =>
      answering(async () => {
        const refusal = gate(workspaceId)
        if (refusal) return refused(403, refusal)
        if (!deps.desk) return refused(503, NO_DESK)
        const answer = await deps.desk.wake(who)
        return answer.ok ? { ok: true, value: null } : refused(409, answer.error)
      }),

    unlockBegin: (workspaceId, who, road = { sealedV2: false }) =>
      answering(async () => {
        const refusal = gate(workspaceId)
        if (refusal) return refused(403, refusal)
        if (!deps.unlock) return refused(503, NO_DESK)
        const value = await deps.unlock.begin(who, road)
        if (!value.ok && value.outcome === 'not-locked') invalidateSources()
        return { ok: true, value }
      }),

    unlock: (workspaceId, wire, who, road = { sealedV2: false }) =>
      answering(async () => {
        const refusal = gate(workspaceId)
        if (refusal) return refused(403, refusal)
        if (!deps.unlock) return refused(503, NO_DESK)
        if (typeof wire !== 'string' || wire.length > UNLOCK_WIRE_MAX) return refused(400, 'That request could not be read.')
        const value = await deps.unlock.unlock(who, wire, road)
        if (value.ok || value.outcome === 'not-locked') invalidateSources()
        return { ok: true, value }
      }),

    unlockForget: (workspaceId, id, who, road = { sealedV2: false }) =>
      answering(async () => {
        const refusal = gate(workspaceId)
        if (refusal) return refused(403, refusal)
        if (!deps.unlock) return refused(503, NO_DESK)
        return { ok: true, value: { ok: true as const, forgotten: deps.unlock.forget(who, id, road) } }
      }),

    whoIs: (credential) => deps.who?.(credential) ?? SOME_DEVICE
  }
}
