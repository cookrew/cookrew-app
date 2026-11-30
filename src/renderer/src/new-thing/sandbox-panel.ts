import { shownSentence, type ProviderOffer, type SandboxOrder } from '../../../shared/cloud'
import type { CloudSandboxes } from '../../../shared/cloud-sandboxes'
import { SANDBOX_ORDER_WORDS as COPY, type CloudAnswer } from '../../../shared/cloud-words'

export interface SandboxTransport extends Pick<CloudSandboxes, 'providers' | 'orders'> {
  order(input: { readonly provider: string; readonly firstTask?: string }): Promise<CloudAnswer<SandboxOrder>>
  end(id: string): Promise<CloudAnswer<SandboxOrder | null>>
}

export interface PanelState {
  readonly providers: readonly ProviderOffer[]
  /** Every order that is not over: an ended one is never held, so it is never listed (a failed one stays, with its sentence). */
  readonly orders: readonly SandboxOrder[]
  readonly dismissed: readonly string[]
  readonly busy: string | null
  readonly problem: string | null
  readonly offersProblem: string | null
  readonly loadedOffers: boolean
  /** Said once where the list is: the user's Remove ended a sandbox, or found it already ended. */
  readonly notice: string | null
  /** An order the registry has held at ending past ENDING_SLOW_MS: it ends it itself. */
  readonly slow: string | null
}

const REFRESH_MS = 3_000
/** Once an end is slow, the list is read less often: the registry ends it, nothing here retries. */
const SLOW_REFRESH_MS = 30_000
/** The registry ends an order its provider has not ended in 5 minutes (shared/cloud.ts). */
export const ENDING_SLOW_MS = 5 * 60_000
/** How long a notice stays where the list is. */
export const NOTICE_MS = 10_000
const moving = (order: SandboxOrder): boolean => ['queued', 'starting', 'joined', 'ending'].includes(order.state)
const TRY_AGAIN = 'That did not work. Try again.'
const nameOf = (order: SandboxOrder | undefined): string => (order && shownSentence(order.name)) || 'Cloud sandbox'
const notOver = (orders: readonly SandboxOrder[]): SandboxOrder[] => orders.filter((order) => order.state !== 'ended')

export function pendingSandboxes(state: Pick<PanelState, 'orders' | 'dismissed'>, machineIds: readonly string[]): SandboxOrder[] {
  return notOver(state.orders).filter((order) => !state.dismissed.includes(order.id) && (order.deviceId === null || !machineIds.includes(order.deviceId)))
}

/** The Remove pressed on this order is still being sent. */
export const removingOf = (state: Pick<PanelState, 'busy'>, id: string): boolean => state.busy === `end:${id}`

async function answerOf<T>(read: () => Promise<CloudAnswer<T>>): Promise<CloudAnswer<T>> {
  try {
    const answer = await read()
    return answer.ok ? answer : { ok: false, why: shownSentence(answer.why) ?? TRY_AGAIN }
  } catch {
    return { ok: false, why: TRY_AGAIN }
  }
}

/** One order list per surface, shared by the sheet, settings and the canvas. */
export function createSandboxPanel(transport: SandboxTransport, onFleetChange?: () => void) {
  let state: PanelState = { providers: [], orders: [], dismissed: [], busy: null, problem: null, offersProblem: null, loadedOffers: false, notice: null, slow: null }
  const listeners = new Set<() => void>()
  let watchers = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  let reading: Promise<void> | undefined
  let offers: Promise<void> | undefined
  let revision = 0
  /** The orders this user's own Remove set ending, with their names: the one that ends is said once. */
  let endedByMe: Readonly<Record<string, string>> = {}
  /** When each ending order was first seen ending here. */
  let endingSince: Readonly<Record<string, number>> = {}

  const update = (next: Partial<PanelState>): void => {
    state = { ...state, ...next }
    for (const listen of listeners) listen()
  }
  const say = (notice: string | null): void => {
    clearTimeout(noticeTimer)
    update({ notice })
    if (notice !== null) noticeTimer = setTimeout(() => update({ notice: null }), NOTICE_MS)
  }
  const schedule = (): void => {
    clearTimeout(timer)
    if (watchers > 0 && state.busy === null && state.orders.some(moving)) {
      timer = setTimeout(() => void refresh(), state.slow === null ? REFRESH_MS : SLOW_REFRESH_MS)
    }
  }
  const slowOf = (orders: readonly SandboxOrder[]): string | null => {
    const at = Date.now()
    const ending = orders.filter((order) => order.state === 'ending')
    endingSince = Object.fromEntries(ending.map((order) => [order.id, endingSince[order.id] ?? at]))
    return ending.some((order) => at - endingSince[order.id] > ENDING_SLOW_MS) ? COPY.slowEnd : null
  }
  const setOrders = (answered: readonly SandboxOrder[]): void => {
    const orders = notOver(answered)
    const fleetChanged =
      answered.some((order) => {
        const previous = state.orders.find((one) => one.id === order.id)
        return order.deviceId !== null && (previous?.deviceId !== order.deviceId || previous.state !== order.state)
      }) || state.orders.some((one) => one.deviceId !== null && !orders.some((order) => order.id === one.id))
    const over = Object.keys(endedByMe).filter((id) => !orders.some((order) => order.id === id))
    const notice = over.length > 0 ? COPY.ended(endedByMe[over[over.length - 1]]) : null
    endedByMe = Object.fromEntries(Object.entries(endedByMe).filter(([id]) => !over.includes(id)))
    update({ orders, slow: slowOf(orders) })
    if (notice !== null) say(notice)
    if (fleetChanged) onFleetChange?.()
  }
  const refresh = (): Promise<void> => {
    if (reading !== undefined) return reading
    const started = revision
    reading = answerOf(transport.orders).then((answer) => {
      if (answer.ok && started === revision && state.busy === null) setOrders(answer.value)
    }).finally(() => {
      reading = undefined
      schedule()
    })
    return reading
  }
  const loadProviders = (): Promise<void> => {
    offers ??= answerOf(transport.providers).then((answer) => {
      update(answer.ok ? { providers: answer.value, offersProblem: null, loadedOffers: true } : { offersProblem: answer.why, loadedOffers: true })
    }).finally(() => { offers = undefined })
    return offers
  }
  const act = async (key: string, work: () => Promise<CloudAnswer<SandboxOrder | null>>, id?: string): Promise<CloudAnswer<SandboxOrder | null> | null> => {
    if (state.busy !== null) return null
    revision += 1
    say(null)
    update({ busy: key, problem: null })
    clearTimeout(timer)
    const answer = await answerOf(work)
    if (answer.ok) {
      const order = answer.value
      const rest = state.orders.filter((one) => one.id !== (order?.id ?? id))
      setOrders(order === null ? rest : [order, ...rest])
    }
    update({ busy: null, problem: answer.ok ? null : answer.why })
    schedule()
    return answer
  }
  /** Read the list again now, after one already on its way (its answer is from before the press). */
  const refreshAfter = async (): Promise<void> => {
    await reading
    await refresh()
  }

  return {
    get: (): PanelState => state,
    subscribe: (listen: () => void): (() => void) => {
      listeners.add(listen)
      return () => { listeners.delete(listen) }
    },
    watch: (): (() => void) => {
      if (++watchers === 1) void refresh()
      return () => {
        watchers -= 1
        schedule()
      }
    },
    refresh,
    loadProviders,
    clearProblem: (): void => update({ problem: null }),
    order: async (provider: string, task: string): Promise<boolean> => {
      const firstTask = task.trim()
      const answer = await act('order', () => transport.order({ provider, ...(firstTask ? { firstTask } : {}) }))
      if (answer?.ok === false) {
        void loadProviders()
        void refreshAfter()
      }
      return answer?.ok === true
    },
    /**
     * Remove: the row stays while it is sent and while the order is ending, and
     * leaves when a read of the list no longer has it. The end the user's press
     * made is said once; one that had already ended is said at once.
     */
    end: async (id: string): Promise<boolean> => {
      const name = nameOf(state.orders.find((one) => one.id === id))
      const answer = await act(`end:${id}`, () => transport.end(id), id)
      if (answer === null) return false
      if (!answer.ok) {
        void loadProviders()
        void refreshAfter()
      } else if (answer.value === null) {
        endedByMe = Object.fromEntries(Object.entries(endedByMe).filter(([one]) => one !== id))
        say(COPY.alreadyEnded(name))
        void refreshAfter()
      } else if (answer.value.state === 'ended') {
        say(COPY.ended(name))
      } else {
        endedByMe = { ...endedByMe, [id]: nameOf(answer.value) }
      }
      return answer.ok
    },
    dismiss: (id: string): void => update({ dismissed: [...state.dismissed, id] })
  }
}

export type SandboxPanel = ReturnType<typeof createSandboxPanel>
