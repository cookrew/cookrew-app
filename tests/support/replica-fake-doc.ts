/**
 * A REPLICA DOCUMENT SMALL ENOUGH TO READ, for the finger's capture
 * (replica-capture.test.ts): elements with parents and the few properties the
 * capture reads, a document that keeps its listeners and dispatches to them in
 * order, rrweb's mirror (node -> recorded id, a node it never saw is -1), and a
 * clock whose timers run when the test moves it.
 */

export class FakeElement {
  readonly nodeType = 1
  readonly localName: string
  parentNode: FakeElement | null = null
  value = ''
  readOnly = false
  disabled = false
  isContentEditable = false
  readonly attrs: Record<string, string>

  constructor(tag: string, attrs: Record<string, string> = {}) {
    this.localName = tag.toLowerCase()
    this.attrs = { ...attrs }
  }

  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null
  }

  hasAttribute(name: string): boolean {
    return name in this.attrs
  }

  append(...children: FakeElement[]): this {
    for (const child of children) child.parentNode = this
    return this
  }
}

export interface FakeEvent {
  readonly type: string
  readonly target: FakeElement
  readonly key?: string
  readonly keyCode?: number
  readonly isComposing?: boolean
  readonly ctrlKey?: boolean
  readonly metaKey?: boolean
  readonly altKey?: boolean
  defaultPrevented: boolean
  preventDefault(): void
}

type Listener = (event: FakeEvent) => void

export class FakeDocument {
  private readonly listeners = new Map<string, Listener[]>()

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((own) => own !== listener)
    )
  }

  listenerCount(): number {
    return [...this.listeners.values()].reduce((sum, list) => sum + list.length, 0)
  }

  /** One event at `target`, as the phone's browser would fire it; answers whether its default was prevented. */
  fire(type: string, target: FakeElement, extra: Partial<Omit<FakeEvent, 'type' | 'target'>> = {}): boolean {
    const event: FakeEvent = {
      type,
      target,
      defaultPrevented: false,
      preventDefault() {
        event.defaultPrevented = true
      },
      ...extra
    }
    for (const listener of this.listeners.get(type) ?? []) listener(event)
    return event.defaultPrevented
  }
}

/** rrweb's replay mirror: the recorded id of each node it built. */
export class FakeMirror {
  private readonly ids = new Map<FakeElement, number>()

  add(node: FakeElement, id: number): FakeElement {
    this.ids.set(node, id)
    return node
  }

  getId(node: unknown): number {
    return this.ids.get(node as FakeElement) ?? -1
  }
}

export interface FakeClock {
  now: number
  advance(ms: number): void
  readonly timing: {
    now(): number
    later(run: () => void, ms: number): unknown
    cancelLater(handle: unknown): void
  }
  pending(): number
}

export function fakeClock(start = 1000): FakeClock {
  const timers: { at: number; run: () => void; live: boolean }[] = []
  const clock: FakeClock = {
    now: start,
    advance(ms) {
      const until = clock.now + ms
      for (;;) {
        const due = timers.filter((timer) => timer.live && timer.at <= until).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        clock.now = Math.max(clock.now, due.at)
        due.live = false
        due.run()
      }
      clock.now = until
    },
    timing: {
      now: () => clock.now,
      later: (run, ms) => {
        const timer = { at: clock.now + ms, run, live: true }
        timers.push(timer)
        return timer
      },
      cancelLater: (handle) => {
        ;(handle as { live: boolean }).live = false
      }
    },
    pending: () => timers.filter((timer) => timer.live).length
  }
  return clock
}
