import { holdsClosedRoot } from './closed-roots'
import type { ReplicaCdp } from './replica-tap'

/**
 * CLOSED SHADOW ROOTS, JUDGED ON WHAT WAS OBSERVED OF EACH BATCH (review 2026-12-02).
 *
 * A look at the current DOM proves nothing about a closed root attached, echoed
 * from and removed in one task, and reading the whole document per batch was
 * 660 ms at 50k nodes, 16 s at 200k. So:
 *
 *   ONE WHOLE READ PER DOCUMENT (start), and only after a cheap count in the
 *   recorder's world says it is at most REPLICA_DOM_NODES_MAX nodes, within
 *   REPLICA_CHECK_DEADLINE_MS. Every node is then known to CDP.
 *
 *   EVERY INSERTED NODE CDP reports (shallowly) has its whole subtree asked for,
 *   shadow roots of any depth included; what comes back is looked through for a
 *   closed root. A root attached to a known node is reported as it happens
 *   (DOM.shadowRootPushed), also when the host is removed at once (measured).
 *
 *   EVERY ELEMENT THE PAGE REMOVED in the batches a check covers is described
 *   after removal, by reference (the recorder keeps them, recorder-script.ts ·
 *   removedFor), shadow roots included: a host removed in a flash still has its
 *   closed root.
 *
 * A check passes only when all of that is done within the deadline and none of
 * it found a closed root. Anything not inspected (a request that failed, more
 * than REPLICA_CHECK_NODES_MAX nodes, the deadline) fails it: the document is
 * sealed. No network, no side effect: DOM inspection only.
 *
 * CHILD FRAMES are judged by ORIGIN, without looking inside any (a frame's own
 * document is not read): a same-origin child — or one whose origin cannot be
 * compared (about:blank, srcdoc, empty, unparsable), or one there at the start —
 * makes the document the picture. A cross-origin frame cannot reach this page's
 * DOM and is left to the tiles. Chrome's own frames (hidden, no owner element)
 * are not sealed on.
 *
 * FRAMES THE PAGE PUT IN are judged from the page's own report (sensitive-script.ts), sent with each verify:
 * {token, src, srcdoc?, sandbox?}, plus a report on every load (a readable location means same-origin) and on a
 * src attribute change. framesProven seals unless every one is a different http(s) origin with no srcdoc and no
 * sandbox without allow-same-origin. That covers the same-task insert+echo+remove (the observer runs before
 * rrweb's, so the report rides the held batch's verify) and a frame put in after the start. rrweb's own hidden
 * no-src iframes (made in beginRecording · onSerialize, no page element behind them) are the recorder's own and
 * are never reported.
 *
 * ALSO NOT COVERED, BY ANY OBSERVATION: a closed root on a host that is never in
 * the document while the batch is made (created detached, echoed from, dropped).
 */

export const REPLICA_DOM_NODES_MAX = 30_000
export const REPLICA_CHECK_DEADLINE_MS = 3000
export const REPLICA_CHECK_NODES_MAX = 2000
const GROUP = 'cookrew-replica-check'
/** Elements that bring a document of their own. */
const FRAME_ELEMENTS = new Set(['IFRAME', 'FRAME', 'OBJECT', 'EMBED'])
/** How long a check waits for a just-attached frame's navigation before deciding (a real frame navigates at once). */
export const REPLICA_FRAME_GRACE_MS = 500

/** A URL whose document has no origin to compare: about:blank and srcdoc included (fail closed for a child). */
const OPAQUE_URL = /^(about|data|blob|javascript):/i
/** Anything that is not an origin string (empty, null, a URL without a scheme). */
const comparable = (origin: unknown): string | null => {
  if (typeof origin !== 'string') return null
  const value = origin.trim()
  if (value === '' || value === 'null' || OPAQUE_URL.test(value) || !/^[a-z][a-z0-9+.-]*:/i.test(value)) return null
  return value
}

/** A frame's origin: its securityOrigin, else its URL's origin; null when it has none that can be compared. */
export function frameOrigin(frame: { readonly securityOrigin?: unknown; readonly url?: unknown } | undefined): string | null {
  const said = comparable(frame?.securityOrigin)
  if (said !== null) return said
  const url = typeof frame?.url === 'string' ? frame.url : ''
  if (url === '' || OPAQUE_URL.test(url)) return null
  try {
    return comparable(new URL(url).origin)
  } catch {
    return null
  }
}

/**
 * Can two origins be told apart? Only when both are real origin strings: a missing, empty or unparsable one on
 * either side is "same" (fail closed), because nothing proves the frame cannot reach this page's DOM.
 */
export function sameOrigin(one: string | null | undefined, other: string | null | undefined): boolean {
  const a = comparable(one)
  const b = comparable(other)
  if (a === null || b === null) return true
  return a === b
}

/**
 * What the page's own observer says about one inserted frame (recorder-script.ts · sensitive-script.ts). The Mac
 * decides from these and nothing else for frames: a frame is harmless only when its src is a DIFFERENT http(s)
 * origin from this page's, it has no srcdoc, it is not sandboxed without allow-same-origin, and the page could not
 * read its location at load. Anything missing or unparsable is not knowing (sealed).
 */
export interface FrameReport {
  readonly token?: unknown
  readonly src?: string | null
  readonly srcdoc?: unknown
  readonly sandbox?: string | null
  /** At the frame's load the page read its location: it is same-origin. */
  readonly readable?: unknown
}

/** Are all the frames the page reported harmless (a different http(s) origin, no srcdoc, no sandbox trick)? */
export function framesProven(reports: readonly FrameReport[] | undefined, topUrl: string | null): boolean {
  if (reports === undefined || reports.length === 0) return true
  let top: URL
  try {
    if (topUrl === null) return false
    top = new URL(topUrl)
  } catch {
    return false
  }
  for (const report of reports) {
    if (typeof report !== 'object' || report === null) return false
    if (report.readable === true) return false
    if (report.srcdoc !== undefined && report.srcdoc !== null && report.srcdoc !== false) return false
    if (typeof report.sandbox === 'string' && !/\ballow-same-origin\b/i.test(report.sandbox)) return false
    const src = typeof report.src === 'string' ? report.src : null
    if (src === null) return false
    let resolved: URL
    try {
      resolved = new URL(src, top)
    } catch {
      return false
    }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return false
    if (resolved.origin === top.origin) return false
  }
  return true
}

interface FrameTree {
  readonly frame?: { readonly id?: unknown; readonly parentId?: unknown; readonly securityOrigin?: unknown; readonly url?: unknown }
  readonly childFrames?: readonly FrameTree[]
}

/** Every child frame under `tree`, however deep (the top frame itself is not one). */
function descendantFrames(tree: FrameTree | undefined): NonNullable<FrameTree['frame']>[] {
  const out: NonNullable<FrameTree['frame']>[] = []
  const stack = [...(tree?.childFrames ?? [])]
  while (stack.length > 0) {
    const node = stack.pop() as FrameTree
    if (node.frame) out.push(node.frame)
    for (const child of node.childFrames ?? []) stack.push(child)
  }
  return out
}

/** `work` within `ms`, or `fallback`. */
function within<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms)
    timer.unref?.()
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(fallback)
      }
    )
  })
}

export interface GuardContext {
  /** The recorder's world now, or null. */
  readonly context: () => number | null
  /** The function that answers a check's removed elements as an array (recorder-script.ts · REMOVED_FUNCTION). */
  readonly removedFunction: string
  /** A closed root was seen: the session and the page are told. */
  readonly onClosed: () => void
  readonly deadlineMs?: number
}

export class ClosedRootGuard {
  private gen = 0
  private pending: Promise<void>[] = []
  private uninspectable = false
  private closedSeen = false
  /** The page's origin, and the child frames attached since the start whose origin is not yet known. */
  private topOrigin: string | null = null
  /** This page's URL, for resolving a frame's src (framesProven). */
  private topUrl: string | null = null
  private readonly unknown = new Set<string>()
  /** After this document's start read: frames attaching or navigating from then on are judged by origin. */
  private live = false
  private readonly off: (() => void)[] = []

  constructor(
    private readonly cdp: ReplicaCdp,
    private readonly ctx: GuardContext
  ) {
    const on = (method: string, handler: (params: Record<string, unknown>) => void): void => {
      cdp.on(method, handler)
      this.off.push(() => cdp.off(method, handler))
    }
    on('DOM.childNodeInserted', (params) => {
      const node = params.node as { nodeId?: unknown; nodeName?: unknown } | undefined
      // A frame element put in after the start: its frame is page content when it attaches (not Chrome's own).

      if (holdsClosedRoot(node)) return this.closed()
      if (typeof node?.nodeId === 'number') this.ask(node.nodeId)
    })
    on('DOM.setChildNodes', (params) => {
      if (Array.isArray(params.nodes) && params.nodes.some((one) => holdsClosedRoot(one))) this.closed()
    })
    on('DOM.shadowRootPushed', (params) => {
      const root = params.root as { nodeId?: unknown } | undefined
      if (holdsClosedRoot(root)) return this.closed()
      // An open root: its content is asked for, so a closed root inside it is seen too.
      if (typeof root?.nodeId === 'number') this.ask(root.nodeId)
    })
    // A child frame: its origin decides, at its navigation (frameAttached carries none). Same-origin, or an
    // origin that cannot be compared, seals; a cross-origin one cannot reach this page's DOM (it is tile-backed).
    on('Page.frameAttached', (params) => {
      // Frames are judged from the page's own report (framesProven); this is kept only for the detached cleanup.
      if (this.live && typeof params.frameId === 'string') this.unknown.delete(params.frameId)
    })
    on('Page.frameNavigated', (params) => {
      const frame = params.frame as { id?: unknown; parentId?: unknown; securityOrigin?: unknown; url?: unknown } | undefined
      if (!this.live || typeof frame?.parentId !== 'string' || typeof frame.id !== 'string') return
      const id = frame.id
      this.unknown.delete(id)
      if (!sameOrigin(this.topOrigin, frameOrigin(frame))) return
      // Same-origin (or not comparable): sealed once it is page content (an owner element; Chrome's own
      // speculative frames have none). OPEN: a frame attached and taken away before this check is not sealed
      // (review 2026-12-02, item 1) — the owner lookup cannot be trusted after a detach, and Chrome's own hidden
      // iframes make the stricter rule seal ordinary pages. The replica stays off by default until it is settled.
      void this.owned(id).then((owned) => {
        if (owned) this.closed()
      })
    })
    on('Page.frameDetached', (params) => {
      if (typeof params.frameId === 'string') this.unknown.delete(params.frameId)
    })
    // A new document: nothing of the old one holds, its frames included.
    on('DOM.documentUpdated', () => {
      this.gen += 1
      this.pending = []
      this.unknown.clear()
      this.live = false
    })
  }

  get sealed(): boolean {
    return this.closedSeen
  }

  /** Are the frames the page reported harmless (framesProven, against this page's URL)? */
  framesProven(reports: readonly FrameReport[] | undefined): boolean {
    return framesProven(reports, this.topUrl)
  }

  private get deadline(): number {
    return this.ctx.deadlineMs ?? REPLICA_CHECK_DEADLINE_MS
  }

  private closed(): void {
    if (this.closedSeen) return
    this.closedSeen = true
    this.ctx.onClosed()
  }

  /**
   * Does this frame have an owner element in the page (an iframe/frame/object)? A frame of Chrome's own has none,
   * is not shown to anyone, and cannot echo into the page. An error that is not "not found" is not knowing (owned).
   */
  private async owned(frameId: string): Promise<boolean> {
    try {
      const owner = (await this.cdp.send('DOM.getFrameOwner', { frameId })) as { backendNodeId?: unknown }
      return typeof owner?.backendNodeId === 'number'
    } catch (error) {
      return !/not found/i.test(String(error))
    }
  }

  /** The whole subtree under a node CDP just reported, shadow roots included; a failure is not knowing. */
  private ask(nodeId: number): void {
    if (this.pending.length >= REPLICA_CHECK_NODES_MAX) {
      this.uninspectable = true
      return
    }
    const gen = this.gen
    this.pending.push(
      this.cdp.send('DOM.requestChildNodes', { nodeId, depth: -1, pierce: true }).then(
        () => undefined,
        () => {
          if (gen === this.gen) this.uninspectable = true
        }
      )
    )
  }

  /**
   * A recorder is ready in a document: may it begin unsealed? A count first (cheap, in the recorder's world),
   * then the one whole read, within the deadline. Too big, too slow, unreadable, or a closed root: false.
   */
  async start(): Promise<boolean> {
    this.gen += 1
    this.pending = []
    this.uninspectable = false
    this.closedSeen = false
    const context = this.ctx.context()
    if (context === null) return false
    const count = await within(
      this.cdp.send('Runtime.evaluate', { expression: "document.getElementsByTagName('*').length", contextId: context, returnByValue: true }) as Promise<{ result?: { value?: unknown } }>,
      this.deadline,
      null
    )
    const nodes = count?.result?.value
    if (typeof nodes !== 'number' || nodes > REPLICA_DOM_NODES_MAX) return false
    const read = await within(this.cdp.send('DOM.getDocument', { depth: -1, pierce: true }) as Promise<{ root?: unknown }>, this.deadline, null)
    if (read === null || typeof read.root !== 'object' || read.root === null) return false
    // The page's own origin and its child frames, from CDP's frame tree (no look inside any frame). The Page
    // domain for the events that follow.
    await Promise.resolve()
      .then(() => this.cdp.send('Page.enable'))
      .catch(() => undefined)
    const tree = await within(this.cdp.send('Page.getFrameTree') as Promise<{ frameTree?: FrameTree }>, this.deadline, null)
    if (tree === null || typeof tree.frameTree !== 'object') return false
    this.topOrigin = frameOrigin(tree.frameTree.frame)
    this.topUrl = typeof tree.frameTree.frame?.url === 'string' ? tree.frameTree.frame.url : null
    this.unknown.clear()
    for (const frame of descendantFrames(tree.frameTree)) {
      // Any same-origin child (or one whose origin cannot be compared: about:blank, srcdoc, empty) seals, once it
      // is page content (an owner element; Chrome's own hidden frames have none).
      const id = typeof frame.id === 'string' ? frame.id : ''
      if (sameOrigin(this.topOrigin, frameOrigin(frame)) && (await this.owned(id))) return false
    }
    this.live = true
    return !holdsClosedRoot(read.root) && !this.closedSeen
  }

  /** May the events the recorder held for `token` go? Everything observed for them inspected, nothing closed, in time. */
  async check(token: number): Promise<boolean> {
    if (this.closedSeen || this.uninspectable) return false
    const waiting = this.pending
    this.pending = []
    const settled = await within(Promise.all(waiting).then(() => true), this.deadline, false)
    if (!settled || this.closedSeen || this.uninspectable) return false
    const removed = await within(this.removedClean(token), this.deadline, false)
    return removed && !this.closedSeen && !this.uninspectable
  }

  /** The elements removed in the batches `token` covers, described after removal: none may hold a closed root. */
  private async removedClean(token: number): Promise<boolean> {
    const context = this.ctx.context()
    if (context === null) return false
    try {
      const list = (await this.cdp.send('Runtime.callFunctionOn', {
        functionDeclaration: this.ctx.removedFunction,
        executionContextId: context,
        arguments: [{ value: token }],
        returnByValue: false,
        objectGroup: GROUP
      })) as { result?: { objectId?: unknown }; exceptionDetails?: unknown }
      if (list?.exceptionDetails || typeof list?.result?.objectId !== 'string') return false
      const properties = (await this.cdp.send('Runtime.getProperties', { objectId: list.result.objectId, ownProperties: true })) as {
        result?: readonly { name?: unknown; value?: { objectId?: unknown; subtype?: unknown } }[]
      }
      const nodes = (properties?.result ?? []).filter((one) => /^\d+$/.test(String(one.name)) && one.value?.subtype === 'node' && typeof one.value.objectId === 'string')
      if (nodes.length > REPLICA_CHECK_NODES_MAX) return false
      for (const one of nodes) {
        const described = (await this.cdp.send('DOM.describeNode', { objectId: one.value?.objectId, depth: -1, pierce: true })) as { node?: unknown }
        if (typeof described?.node !== 'object' || described.node === null) return false
        if (holdsClosedRoot(described.node)) {
          this.closed()
          return false
        }
      }
      return true
    } catch {
      return false
    } finally {
      await this.cdp.send('Runtime.releaseObjectGroup', { objectGroup: GROUP }).catch(() => undefined)
    }
  }

  stop(): void {
    for (const off of this.off.splice(0)) off()
  }
}
