// THE WINDOW'S LIVE VIEWS OF TERMINALS (pty:attach, pty:detach).
//
// One viewer per terminal: repeated attaches (a remount, a reload) replace the
// one before, and stacked listeners would double every byte of output. The
// binding owns the viewer lease, so a window that reloads or crashes releases
// it even when it cannot send pty:detach.
//
// A viewer is bound to the terminal, not to its pane: a shell the person left
// with `exit`, or an agent that stopped, starts again in a new pane at the next
// key, and the open view follows it there. It used to stay on the ended pane,
// so what was typed ran out of sight in a screen that never moved.

export interface ViewedSession {
  on(event: 'data' | 'replay', listener: (text: string) => void): unknown
  removeListener(event: 'data' | 'replay', listener: (text: string) => void): unknown
  geometry(): object
  replayFrame(): string
}

export interface ViewerSender {
  isDestroyed(): boolean
  send(channel: string, ...args: unknown[]): void
  once(event: 'destroyed', listener: () => void): unknown
  removeListener(event: 'destroyed', listener: () => void): unknown
}

export interface PtyViewerDeps<S> {
  session: (terminalId: string) => S | undefined
  /** Hear each new pane the terminal gets; the answer stops it. */
  onSpawn: (terminalId: string, listener: (session: S) => void) => () => void
  /** Take a viewer lease on the terminal's mirror, starting it; false when it cannot start. */
  acquire: (terminalId: string) => boolean
  /** The mirror running, with no lease taken. */
  ensure: (terminalId: string) => boolean
  release: (terminalId: string) => void
  subscribe: (terminalId: string) => void
  unsubscribe: (terminalId: string) => void
}

interface Binding<S> {
  readonly session: S
  readonly sender: ViewerSender
  readonly onData: (data: string) => void
  readonly onReplay: (frame: string) => void
  readonly onDestroyed: () => void
  readonly unfollow: () => void
}

export class PtyViewers<S extends ViewedSession> {
  private readonly bindings = new Map<string, Binding<S>>()

  constructor(private readonly deps: PtyViewerDeps<S>) {}

  /** The sender views the terminal from now on. False when its pane cannot be reached yet. */
  attach(terminalId: string, sender: ViewerSender): boolean {
    const previous = this.bindings.get(terminalId)
    try {
      if (!(previous ? this.deps.ensure(terminalId) : this.deps.acquire(terminalId))) return false
    } catch (error) {
      console.error(`Lazy terminal attach failed for '${terminalId}':`, error)
      return false
    }
    const session = this.deps.session(terminalId)
    if (!session) {
      if (!previous) this.deps.release(terminalId)
      return false
    }
    // A replacement keeps the lease and the transcript subscription.
    this.unbind(terminalId)
    this.bind(terminalId, session, sender)
    if (!previous) this.deps.subscribe(terminalId)
    return this.show(terminalId)
  }

  detach(terminalId: string, sender: ViewerSender): void {
    if (this.bindings.get(terminalId)?.sender === sender) this.drop(terminalId)
  }

  private bind(terminalId: string, session: S, sender: ViewerSender): void {
    const mine = (): boolean => this.bindings.get(terminalId) === binding
    // The window can be closed or reloaded while the pane keeps emitting, and
    // sending to a destroyed one throws.
    const gone = (): boolean => {
      if (!sender.isDestroyed()) return false
      if (mine()) this.drop(terminalId)
      return true
    }
    const binding: Binding<S> = {
      session,
      sender,
      onData: (data) => {
        if (!gone()) sender.send(`pty:data:${terminalId}`, data)
      },
      // The pane changed size and its screen was drawn again. The NEW size goes
      // first, as at an attach: a viewer on its old grid applied herdr's deltas
      // for another size to it (the phone's garbled screen and doubled lines).
      onReplay: (frame) => {
        if (gone()) return
        sender.send(`pty:hello:${terminalId}`, { ...session.geometry(), resized: true })
        sender.send(`pty:data:${terminalId}`, frame)
      },
      onDestroyed: () => {
        if (mine()) this.drop(terminalId)
      },
      // The terminal runs in a new pane: the view goes on there.
      unfollow: this.deps.onSpawn(terminalId, (next) => {
        if (!mine() || next === session) return
        this.unbind(terminalId)
        this.bind(terminalId, next, sender)
        this.show(terminalId)
      })
    }
    this.bindings.set(terminalId, binding)
    session.on('data', binding.onData)
    session.on('replay', binding.onReplay)
    sender.once('destroyed', binding.onDestroyed)
  }

  /**
   * The size BEFORE the bytes: the frame's wrapping is baked in at the mirror's
   * columns, so a view that paints it at its own width re-wraps every long line.
   * The frame is faithful ANSI, not plain text (PtySession.replayFrame).
   */
  private show(terminalId: string): boolean {
    const binding = this.bindings.get(terminalId)
    if (!binding) return false
    try {
      binding.sender.send(`pty:hello:${terminalId}`, binding.session.geometry())
      binding.sender.send(`pty:data:${terminalId}`, binding.session.replayFrame())
      return true
    } catch (error) {
      this.drop(terminalId)
      console.error(`Terminal replay failed for '${terminalId}':`, error)
      return false
    }
  }

  private unbind(terminalId: string): void {
    const binding = this.bindings.get(terminalId)
    if (!binding) return
    binding.session.removeListener('data', binding.onData)
    binding.session.removeListener('replay', binding.onReplay)
    binding.sender.removeListener('destroyed', binding.onDestroyed)
    binding.unfollow()
    this.bindings.delete(terminalId)
  }

  private drop(terminalId: string): void {
    if (!this.bindings.has(terminalId)) return
    this.unbind(terminalId)
    this.deps.unsubscribe(terminalId)
    this.deps.release(terminalId)
  }
}
