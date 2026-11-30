import type { MacWindow } from './mac-bridge'
import type { ViewerWho } from '../shared/remote-access'
import type { PhoneViewport } from '../shared/phone-screen'
import { phoneScreenSize, type VirtualDisplay, type VirtualScreen } from './virtual-screen'

/** The card may take a moment to appear; a line that drops can reconnect. */
export const PHONE_SCREEN_JOIN_MS = 30_000
export const PHONE_SCREEN_RECONNECT_MS = 15_000
const PHONE_SCREEN_MAX_MS = 15 * 60_000

export interface PhoneWindowAsk {
  readonly workspace: string
  readonly card: string
  readonly who: ViewerWho
  readonly windowId: number
  readonly app: string
  readonly viewport: PhoneViewport
}

export interface PhoneWindow {
  readonly pid: number
  /** Place the window and return the operation that puts it back. */
  moveTo(display: VirtualDisplay): Promise<() => Promise<void>>
}

type EndFilter = { readonly card?: string; readonly workspace?: string; readonly who?: ViewerWho }
interface Lease {
  readonly ask: PhoneWindowAsk
  readonly viewers: Set<symbol>
  readonly ready: Promise<void>
  closing: Promise<void> | null
  wait: ReturnType<typeof setTimeout> | null
  restore: (() => Promise<void>) | null
  expiry: ReturnType<typeof setTimeout> | null
  pid: number | null
  display: VirtualDisplay | null
}

/** One screen on a Mac; only its originating device's viewers keep it alive. */
export class PhoneWindowSession {
  private lease: Lease | null = null
  private disposed = false

  constructor(private readonly deps: {
    readonly display: Pick<VirtualScreen, 'start' | 'stop' | 'held'>
    readonly window: (id: number, app: string) => Promise<PhoneWindow>
    readonly viewerActive?: (who: ViewerWho) => boolean
    readonly onEnding?: (card: string) => void
    readonly onRestoreError?: (error: unknown) => void
  }) {}

  async open<T>(ask: PhoneWindowAsk, allowed: () => Promise<boolean>, publish: () => T): Promise<T> {
    if (this.disposed) throw new Error('Cookrew is shutting down.')
    if (this.lease) throw new Error('A phone screen is already in use on this Mac.')
    let ready = (): void => undefined
    const lease: Lease = {
      ask, viewers: new Set(), wait: null, expiry: null, closing: null, restore: null, display: null, pid: null,
      ready: new Promise<void>((resolve) => { ready = resolve })
    }
    this.lease = lease
    try {
      await this.check(lease, allowed)
      const window = await this.deps.window(ask.windowId, ask.app)
      const display = await this.deps.display.start(phoneScreenSize(ask.viewport))
      if (!display) throw new Error('macOS could not create the phone screen. You can still share the window normally.')
      await this.check(lease, allowed)
      lease.restore = await window.moveTo(display)
      lease.pid = window.pid
      lease.display = display
      await this.check(lease, allowed)
      const result = publish()
      lease.expiry = setTimeout(() => { void this.close(lease) }, PHONE_SCREEN_MAX_MS)
      lease.expiry.unref()
      this.arm(lease, PHONE_SCREEN_JOIN_MS)
      return result
    } catch (error) {
      ready()
      await this.close(lease)
      throw error
    } finally {
      ready()
    }
  }

  private async check(lease: Lease, allowed: () => Promise<boolean>): Promise<void> {
    if (lease.closing || !(await allowed()) || lease.closing) throw new Error('The phone screen is no longer allowed on this Mac.')
  }

  owns(card: string, who: ViewerWho): boolean {
    const owner = this.live(card)?.ask.who
    return !who.here && owner?.key === who.key && owner.admission === who.admission
  }

  reserves(windowId: number): boolean {
    return this.lease?.ask.windowId === windowId
  }

  active(card: string): boolean {
    return this.live(card) !== null
  }

  matches(card: string, window: MacWindow): boolean {
    const lease = this.live(card)
    const display = this.deps.display.held()
    if (!lease || !display || window.id !== lease.ask.windowId || window.pid !== lease.pid) return false
    const slack = 2  // WindowServer and Accessibility may round a point differently.
    return window.x >= display.x - slack && window.y >= display.y - slack &&
      window.x + window.width <= display.x + display.width + slack && window.y + window.height <= display.y + display.height + slack
  }

  private live(card: string): Lease | null {
    const lease = this.lease
    if (!lease || lease.closing || lease.ask.card !== card || !lease.restore ||
      lease.display?.id !== this.deps.display.held()?.id) return null
    if (this.deps.viewerActive && !this.deps.viewerActive(lease.ask.who)) {
      void this.close(lease)
      return null
    }
    return lease
  }

  enter(card: string, who: ViewerWho): () => void {
    const lease = this.live(card)
    if (!lease || !this.owns(card, who)) return () => undefined
    const viewer = Symbol()
    lease.viewers.add(viewer)
    this.clearWait(lease)
    return () => {
      if (lease.viewers.delete(viewer) && lease.viewers.size === 0 && !lease.closing) this.arm(lease, PHONE_SCREEN_RECONNECT_MS)
    }
  }

  end(filter: EndFilter = {}): Promise<void> {
    const lease = this.lease
    if (!lease || (filter.card !== undefined && lease.ask.card !== filter.card) ||
      (filter.workspace !== undefined && lease.ask.workspace !== filter.workspace) ||
      (filter.who && !filter.who.here && (filter.who.key !== lease.ask.who.key ||
        (filter.who.admission !== undefined && filter.who.admission !== lease.ask.who.admission)))) return Promise.resolve()
    return this.close(lease)
  }

  dispose(): Promise<void> {
    this.disposed = true
    return this.end()
  }

  private arm(lease: Lease, ms: number): void {
    this.clearWait(lease)
    if (lease.viewers.size > 0) return
    lease.wait = setTimeout(() => { void this.close(lease) }, ms)
    lease.wait.unref()
  }

  private clearWait(lease: Lease): void {
    if (lease.wait !== null) clearTimeout(lease.wait)
    lease.wait = null
  }

  private close(lease: Lease): Promise<void> {
    this.clearWait(lease)
    if (lease.closing) return lease.closing
    if (lease.expiry) clearTimeout(lease.expiry)
    lease.closing = lease.ready.then(async () => {
      try {
        try {
          this.deps.onEnding?.(lease.ask.card)
        } finally {
          await lease.restore?.()
        }
      } catch (error) {
        this.deps.onRestoreError?.(error)
      } finally {
        this.deps.display.stop()
        this.lease = null
      }
    })
    return lease.closing
  }
}
