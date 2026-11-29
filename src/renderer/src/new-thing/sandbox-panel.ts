import { shownSentence, type ProviderOffer, type SandboxOrder } from '../../../shared/cloud'
import type { CloudSandboxes } from '../../../shared/cloud-sandboxes'
import type { CloudAnswer } from '../../../shared/cloud-words'

export interface SandboxTransport extends Pick<CloudSandboxes, 'providers' | 'orders'> {
  order(input: { readonly provider: string; readonly firstTask?: string }): Promise<CloudAnswer<SandboxOrder>>
  end(id: string): Promise<CloudAnswer<SandboxOrder | null>>
}

interface PanelState {
  readonly providers: readonly ProviderOffer[]
  readonly orders: readonly SandboxOrder[]
  readonly dismissed: readonly string[]
  readonly busy: string | null
  readonly problem: string | null
  readonly offersProblem: string | null
  readonly loadedOffers: boolean
}

const REFRESH_MS = 3_000
const moving = (order: SandboxOrder): boolean => ['queued', 'starting', 'joined', 'ending'].includes(order.state)
const TRY_AGAIN = 'That did not work. Try again.'

export function pendingSandboxes(state: PanelState, machineIds: readonly string[]): SandboxOrder[] {
  return state.orders.filter((order) => order.state !== 'ended' && !state.dismissed.includes(order.id) && (order.deviceId === null || !machineIds.includes(order.deviceId)))
}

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
  let state: PanelState = { providers: [], orders: [], dismissed: [], busy: null, problem: null, offersProblem: null, loadedOffers: false }
  const listeners = new Set<() => void>()
  let watchers = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let reading: Promise<void> | undefined
  let offers: Promise<void> | undefined
  let revision = 0

  const update = (next: Partial<PanelState>): void => {
    state = { ...state, ...next }
    for (const listen of listeners) listen()
  }
  const schedule = (): void => {
    clearTimeout(timer)
    if (watchers > 0 && state.busy === null && state.orders.some(moving)) {
      timer = setTimeout(() => void refresh(), REFRESH_MS)
    }
  }
  const setOrders = (orders: readonly SandboxOrder[]): void => {
    const fleetChanged = orders.some((order) => {
      const previous = state.orders.find((one) => one.id === order.id)
      return order.deviceId !== null && (previous?.deviceId !== order.deviceId || previous.state !== order.state)
    })
    update({ orders })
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
  const act = async (key: string, work: () => Promise<CloudAnswer<SandboxOrder | null>>, id?: string): Promise<boolean> => {
    if (state.busy !== null) return false
    revision += 1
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
    if (!answer.ok) {
      void loadProviders()
      await reading
      void refresh()
    }
    return answer.ok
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
    order: (provider: string, task: string): Promise<boolean> => {
      const firstTask = task.trim()
      return act('order', () => transport.order({ provider, ...(firstTask ? { firstTask } : {}) }))
    },
    end: (id: string): Promise<boolean> => act(`end:${id}`, () => transport.end(id), id),
    dismiss: (id: string): void => update({ dismissed: [...state.dismissed, id] })
  }
}

export type SandboxPanel = ReturnType<typeof createSandboxPanel>
