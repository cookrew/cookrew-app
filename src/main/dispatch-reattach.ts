/**
 * THE TYPED FALLBACK FINDS ITS OWN TERMINAL (2026-12-20).
 *
 * A dispatch's last resort types the brief into the agent's terminal. It typed
 * only into a terminal something already held open (a viewer, a turn in
 * progress), so an agent nobody was looking at, on a backend with no native
 * submission, failed every dispatch with "could not deliver": a cloud
 * sandbox's agent from its first minute, and any agent once its last viewer
 * had been gone a while.
 *
 * Now a fallback with no terminal attaches one, as a person's first key does
 * (agent-wake.ts), and types into that.
 */

export interface ReattachDeps<S> {
  /** The agent's terminal, when one is attached. */
  session(agentId: string): S | undefined
  /** Attach it, and answer once it takes input; undefined when it cannot be had. */
  wake(agentId: string): Promise<S | undefined>
  /** Paste and submit; true when the brief went in whole. Asks `stillValid` before each write. */
  type(session: S, prompt: string, stillValid: () => boolean): Promise<boolean>
  /** The terminal was attached here, for this delivery alone: nobody else is counted as holding it. */
  attachedHere?(agentId: string): void
}

/** Without `stillValid` the delivery is always still wanted. */
const ALWAYS = (): boolean => true

export function reattachDelivery<S>(deps: ReattachDeps<S>): (agentId: string, prompt: string, stillValid?: () => boolean) => Promise<boolean> {
  return async (agentId, prompt, stillValid = ALWAYS) => {
    const held = deps.session(agentId)
    if (held !== undefined) return deps.type(held, prompt, stillValid)
    // A delivery cancelled before the attach starts none.
    if (!stillValid()) return false
    const woken = await deps.wake(agentId).catch(() => undefined)
    if (woken === undefined) return false
    try {
      // Cancelled while it attached: the terminal is up, and nothing is typed.
      return stillValid() ? await deps.type(woken, prompt, stillValid) : false
    } finally {
      deps.attachedHere?.(agentId)
    }
  }
}
