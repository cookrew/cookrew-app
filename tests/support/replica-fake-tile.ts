/**
 * THE FEW DOM PARTS A TILE TOUCHES (replica-tile-paint/touch tests): an element
 * with an inline style and a box, the replay mirror both ways, and a window
 * that keeps listeners in order and stops an event when one says so.
 */

export class FakeStyle {
  private readonly props = new Map<string, { value: string; priority: string }>()

  setProperty(name: string, value: string, priority = ''): void {
    this.props.set(name, { value, priority })
  }

  getPropertyValue(name: string): string {
    return this.props.get(name)?.value ?? ''
  }

  getPropertyPriority(name: string): string {
    return this.props.get(name)?.priority ?? ''
  }

  removeProperty(name: string): void {
    this.props.delete(name)
  }

  /** What rrweb does when the page rewrites the style attribute. */
  wipe(): void {
    this.props.clear()
  }
}

export interface Box {
  left: number
  top: number
  width: number
  height: number
}

export class FakeTileElement {
  readonly nodeType = 1
  isConnected = true
  readonly style = new FakeStyle()

  constructor(
    readonly localName: string,
    public box: Box = { left: 20, top: 100, width: 300, height: 200 }
  ) {}

  getBoundingClientRect(): Box & { right: number; bottom: number } {
    return { ...this.box, right: this.box.left + this.box.width, bottom: this.box.top + this.box.height }
  }
}

/** rrweb's replay mirror, both ways. */
export class FakeTileMirror {
  private readonly nodes = new Map<number, FakeTileElement>()

  set(id: number, node: FakeTileElement | null): void {
    if (node === null) this.nodes.delete(id)
    else this.nodes.set(id, node)
  }

  getId(node: unknown): number {
    for (const [id, own] of this.nodes) if (own === node) return id
    return -1
  }

  /** Typed as rrweb's: the painter reads only nodeType, isConnected, style and the box. */
  getNode(id: number): Node | null {
    return (this.nodes.get(id) ?? null) as unknown as Node | null
  }
}

export interface FiredEvent {
  readonly type: string
  readonly clientX?: number
  readonly clientY?: number
  readonly pointerId?: number
  readonly touches?: readonly { clientX: number; clientY: number }[]
  stopped: boolean
  prevented: boolean
  stopPropagation(): void
  stopImmediatePropagation(): void
  preventDefault(): void
}

type Listener = (event: FiredEvent) => void

export class FakeWindow {
  private readonly listeners: { type: string; listener: Listener; options: unknown }[] = []

  addEventListener(type: string, listener: Listener, options?: unknown): void {
    this.listeners.push({ type, listener, options })
  }

  removeEventListener(type: string, listener: Listener): void {
    const index = this.listeners.findIndex((one) => one.type === type && one.listener === listener)
    if (index >= 0) this.listeners.splice(index, 1)
  }

  count(): number {
    return this.listeners.length
  }

  optionsOf(type: string): unknown {
    return this.listeners.find((one) => one.type === type)?.options
  }

  fire(type: string, extra: Partial<Pick<FiredEvent, 'clientX' | 'clientY' | 'pointerId' | 'touches'>> = {}): FiredEvent {
    const event: FiredEvent = {
      type,
      ...extra,
      stopped: false,
      prevented: false,
      stopPropagation() {
        event.stopped = true
      },
      stopImmediatePropagation() {
        event.stopped = true
      },
      preventDefault() {
        event.prevented = true
      }
    }
    for (const one of this.listeners.filter((own) => own.type === type)) one.listener(event)
    return event
  }
}
