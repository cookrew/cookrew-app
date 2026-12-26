// Lifecycle owner for interactive browser nodes.
//
// Instances are keyed to browser nodes, not stream viewers. Starting instances
// are tracked as first-class resources so node deletion and app shutdown can
// signal them immediately and await bounded Chromium shutdown even before CDP
// startup completes.

import path from 'node:path'
import type { BrowserNodeData, BrowserTab } from '../shared/model'
import { activeBrowserTab, browserTabs } from '../shared/model'
import { HeadlessInstance, type HeadlessCookie, type HeadlessOptions, type HeadlessPageState } from './headless-chrome'
import type { BrowserInstance } from './browser-instance'
import { parseUseUrl, useUrl, type UseTarget } from '../shared/use-url'
import { mainDrawsCard } from './browser-owner'
import { browserDownloadsDir } from './browser-downloads'
import type { VaultCookie } from './card-cookie-shape'

/** How long a closing Chrome gets to hand over its cookies (keepCookies); then it is closed without. */
export const COOKIE_CAPTURE_MS = 3000

/**
 * The most the app's quit waits for every card's instance to stop (shutdown).
 * A device whose stop or start never settles held the quit with no end
 * (2026-11-29: 0.6.67 sat half shut down until it was killed); past this the
 * quit goes on and the cards still stopping are named in the log. Above
 * COOKIE_CAPTURE_MS plus a Chrome's own graceful close, so a well Chrome
 * always gets to hand over its cookies.
 */
export const SHUTDOWN_BOUND_MS = 10_000

const SIZE_MIN = 320
const SIZE_MAX = 2048

function clampSize(value: number, fallback: number): number {
  return Number.isFinite(value)
    ? Math.min(Math.max(Math.round(value), SIZE_MIN), SIZE_MAX)
    : fallback
}

export interface HeadlessBrowserManagerDeps {
  /**
   * Does a headless Chrome own this machine's PAGES (browser-owner.ts)? A use
   * card never asks: its device needs no Chrome.
   */
  enabled: () => boolean
  chromePath: () => string | null
  /** Starts Chrome as its own responsible app (headless-chrome.ts · chromeSpawnCommand); null: directly. */
  chromeLauncher?: () => string | null
  profileRoot: () => string
  /** One store for installation-scope Chrome data shared by every profile. */
  sharedInstallationRoot?: () => string
  /** A Chrome is about to be started on this card's profile (browser-ran.ts · noteProfileRan). */
  noteProfileRan?: (browserId: string) => void
  /** Where each card's downloads directory goes. Absent: ~/.cookrew/downloads. */
  downloadsRoot?: () => string
  /** Each card page keeps its image bodies for a phone's layout stream (headless-chrome.ts · keepPageBodies). */
  keepPageBodies?: () => boolean
  /** Has this card been watched before (a phone's layout stream attached at least once)? */
  wasWatched?: (browserId: string) => boolean
  /** The pages that rest while nobody looks at their card (page-rest.ts). */
  restsUnseen?: (url: string) => boolean
  /** A phone attached to this card: it is watched from now on. */
  onCardWatched?: (browserId: string) => void
  resolveNode: (browserId: string) => BrowserNodeData | null
  /** Clock for "last used" (liveIds); Date.now by default. */
  now?: () => number
  onPageState: (browserId: string, tabId: string, state: HeadlessPageState) => boolean | void
  onTabOpened: (browserId: string, tab: BrowserTab) => void
  onTabClosed: (browserId: string, tabId: string) => void
  deleteProfile?: (browserId: string) => void | Promise<void>
  makeInstance?: (options: HeadlessOptions) => BrowserInstance
  /**
   * A VIRTUAL iPHONE BEHIND A CARD. A card whose active tab is
   * `vphone://<machine>` is backed by this instead of a Chrome
   * (vphone-instance.ts); absent, such a card is simply unavailable, never
   * a Chrome pointed at an address it cannot load.
   */
  vphone?: { makeInstance: (machine: string, node: BrowserNodeData) => BrowserInstance }
  /**
   * EVERY OTHER USE (shared/use-url.ts): a Mac window or display, an adb
   * phone, a camera. Absent, or answering null, the card is unavailable.
   */
  uses?: { makeInstance: (target: UseTarget, node: BrowserNodeData) => BrowserInstance | null }
  /** A card's instance is gone — replaced, removed or exited: its viewers are let go (browser-cast drop). */
  onInstanceGone?: (browserId: string) => void
  /**
   * Where each card's cookies are kept across a Chrome restart
   * (card-cookie-vault.ts): every card, every site, on by default (owner
   * 11-28). Absent: nothing is kept, as before.
   */
  cookieVault?: CardCookieKeeper
  /** The bound on one Chrome's cookie hand-over; COOKIE_CAPTURE_MS by default. */
  cookieCaptureMs?: number
  /** The bound on the whole shutdown; SHUTDOWN_BOUND_MS by default. */
  shutdownBoundMs?: number
  log?: (line: string) => void
}

/** The slice of the card cookie vault the manager uses. Neither is expected to throw; both are guarded anyway. */
export interface CardCookieKeeper {
  load(browserId: string): readonly VaultCookie[] | null
  save(browserId: string, cookies: readonly unknown[]): unknown
}

interface StartingEntry {
  instance: BrowserInstance
  promise: Promise<BrowserInstance | null>
}

export class HeadlessBrowserManager {
  private readonly instances = new Map<string, BrowserInstance>()
  private readonly starting = new Map<string, StartingEntry>()
  private readonly stopping = new Map<string, Promise<void>>()
  private readonly desired = new Map<string, BrowserNodeData>()
  /** Which device backs each live card (backingOf): a card re-addressed to another device gets a new instance. */
  private readonly backing = new Map<string, string>()
  /** When an agent command or a viewer last touched each card's page (syncNode/get; never peek). */
  private readonly lastUsed = new Map<string, number>()
  private shuttingDown = false
  private shutdownPromise: Promise<void> | null = null
  /** Cookies main set for a card this run (magpie-card-open.ts): every instance started for it gets them first. Memory only. */
  private readonly primed = new Map<string, readonly HeadlessCookie[]>()

  constructor(private readonly deps: HeadlessBrowserManagerDeps) {}

  /**
   * Replace the desired node set, used at boot and workspace switches.
   *
   * Restoring a canvas must not launch one Chromium process per saved browser
   * card. A large workspace can contain hundreds of reference pages, and each
   * headless instance owns a full profile plus several helper processes. Keep
   * cold nodes as metadata only; instances start through get()/syncNode() when
   * a viewer or command actually needs one. Already-live instances remain
   * node-owned and are synchronized to the restored model.
   */
  async replaceNodes(nodes: BrowserNodeData[]): Promise<void> {
    const ids = new Set(nodes.map((node) => node.id))
    const stopping: Promise<void>[] = []
    for (const id of [...this.desired.keys()]) {
      if (!ids.has(id)) stopping.push(this.remove(id))
    }
    const live = nodes.filter(
      (node) => this.instances.has(node.id) || this.starting.has(node.id)
    )
    for (const node of nodes) this.desired.set(node.id, node)
    await Promise.all(stopping)
    await Promise.all(
      live.map((node) => this.syncNode(node).then(() => undefined).catch(() => undefined))
    )
  }

  async syncNode(node: BrowserNodeData): Promise<BrowserInstance | null> {
    if (this.shuttingDown) return null
    if (!this.backs(node)) {
      // A use card sent to a page: the webview takes over, so the device goes.
      if (this.instances.has(node.id) || this.starting.has(node.id)) await this.remove(node.id)
      return null
    }
    this.desired.set(node.id, node)
    this.touch(node.id)
    const live = this.instances.get(node.id)
    if (live && this.backing.get(node.id) !== backingOf(node)) {
      // Same card, another device: a phone card pointed at a second phone,
      // a window card at another app. The old device is let go first.
      this.instances.delete(node.id)
      this.backing.delete(node.id)
      await this.keepCookies(node.id, live)
      await live.stop()
      this.deps.onInstanceGone?.(node.id)
    }
    const instance = await this.ensure(node.id)
    if (!instance) return null
    const latest = this.desired.get(node.id)
    if (!latest) return null
    const active = activeBrowserTab(latest)
    await instance.syncTabs(browserTabs(latest), active.id)
    await instance.resize(
      clampSize(latest.size.width, 800),
      clampSize(latest.size.height, 600)
    )
    return instance
  }

  /**
   * Cards whose page is running or starting — with `usedSince`, only those an
   * agent command or a viewer touched at or after that moment. A switch keeps
   * these (index.ts · keptBrowsers); an idle page outside the resident
   * workspaces may be stopped, its profile (logins, cookies) kept.
   */
  liveIds(usedSince?: number): string[] {
    const ids = [...new Set([...this.instances.keys(), ...this.starting.keys()])]
    return usedSince === undefined ? ids : ids.filter((id) => (this.lastUsed.get(id) ?? -Infinity) >= usedSince)
  }

  /** Whether this card has anything to run here: always for a device, for a page only under headless Chrome. */
  private backs(node: BrowserNodeData): boolean {
    // A file artifact is bytes, not a page: Chrome would only download it again.
    if (node.file) return false
    return mainDrawsCard(node, this.deps.enabled())
  }

  private touch(browserId: string): void {
    this.lastUsed.set(browserId, (this.deps.now ?? Date.now)())
  }

  /**
   * An already-running instance, or null. Unlike get(), this NEVER starts one.
   *
   * For callers whose request must not cause a browser to launch — the card
   * thumbnail poll is the case: it runs for every browser on the canvas, and
   * making a picture is never a reason to spend a Chrome process.
   */
  peek(browserId: string): BrowserInstance | null {
    return this.instances.get(browserId) ?? null
  }

  async get(browserId: string): Promise<BrowserInstance | null> {
    if (this.shuttingDown) return null
    const node = this.deps.resolveNode(browserId)
    if (!node || !this.backs(node)) return null
    this.desired.set(browserId, node)
    this.touch(browserId)
    return this.ensure(browserId)
  }

  private async ensure(browserId: string): Promise<BrowserInstance | null> {
    const existing = this.instances.get(browserId)
    if (existing) return existing
    const pending = this.starting.get(browserId)
    if (pending) return pending.promise
    // A card being stopped (hibernation, a switch) still has its Chrome on the
    // profile directory: a second one started now would find it locked.
    const stopping = this.stopping.get(browserId)
    if (stopping) {
      await stopping.catch(() => undefined)
      return this.ensure(browserId)
    }

    const node = this.desired.get(browserId) ?? this.deps.resolveNode(browserId)
    if (!node || this.shuttingDown) return null
    const instance = this.makeInstanceFor(browserId, node)
    if (!instance) return null
    this.backing.set(browserId, backingOf(node))
    instance.onPageState = (tabId, state) => this.deps.onPageState(browserId, tabId, state)
    instance.onTabOpened = (tab) => this.deps.onTabOpened(browserId, tab)
    instance.onTabClosed = (tabId) => this.deps.onTabClosed(browserId, tabId)
    instance.onExit = () => this.handleExit(browserId, instance)

    const promise = (async (): Promise<BrowserInstance | null> => {
      try {
        await instance.start()
      } catch {
        await instance.stop()
        return null
      }
      const entry = this.starting.get(browserId)
      if (
        this.shuttingDown ||
        !this.desired.has(browserId) ||
        !entry ||
        entry.instance !== instance
      ) {
        if (entry?.instance === instance) await instance.stop()
        return null
      }
      this.instances.set(browserId, instance)
      return instance
    })()

    this.starting.set(browserId, { instance, promise })
    try {
      return await promise
    } finally {
      const entry = this.starting.get(browserId)
      if (entry?.instance === instance) this.starting.delete(browserId)
    }
  }

  /**
   * Sign a card in: the cookies go into the running browser now, and into every
   * Chrome started for this card later this run, before its first page loads.
   */
  async primeCookies(browserId: string, cookies: readonly HeadlessCookie[]): Promise<void> {
    this.primed.set(browserId, cookies)
    // A Chrome that cannot take them now (stopped, crashed) gets them from `primed` when it starts again.
    const live = this.instances.get(browserId)
    if (live?.setCookies) await live.setCookies(cookies).catch(() => undefined)
    // One still starting got its options before this: set them once it is up.
    const starting = this.starting.get(browserId)
    if (starting) {
      const instance = await starting.promise
      if (instance?.setCookies) await instance.setCookies(cookies).catch(() => undefined)
    }
  }

  /** The device a use address names, a Chrome for anything else — or nothing, when the desktop cannot provide it. */
  private makeInstanceFor(browserId: string, node: BrowserNodeData): BrowserInstance | null {
    const active = activeBrowserTab(node)
    const use = parseUseUrl(active.url)
    if (use?.kind === 'vphone') return this.deps.vphone?.makeInstance(use.name, node) ?? null
    if (use) return this.deps.uses?.makeInstance(use, node) ?? null
    const executablePath = this.deps.chromePath()
    if (!executablePath) return null
    const launcher = this.deps.chromeLauncher?.() ?? null
    const options: HeadlessOptions = {
      executablePath,
      ...(launcher ? { launcher } : {}),
      profileDir: path.join(this.deps.profileRoot(), browserId),
      downloadDir: browserDownloadsDir(browserId, this.deps.downloadsRoot?.()),
      ...(this.deps.sharedInstallationRoot
        ? { sharedInstallationDir: this.deps.sharedInstallationRoot() }
        : {}),
      ...(this.deps.noteProfileRan ? { onProfileUse: () => this.deps.noteProfileRan?.(browserId) } : {}),
      width: clampSize(node.size.width, 800),
      height: clampSize(node.size.height, 600),
      tabs: browserTabs(node),
      activeTabId: active.id,
      ...(this.deps.keepPageBodies ? { keepPageBodies: this.deps.keepPageBodies } : {}),
      ...(this.deps.wasWatched ? { watchBodiesFromAttach: () => this.deps.wasWatched?.(browserId) === true } : {}),
      ...(this.deps.restsUnseen ? { restsUnseen: this.deps.restsUnseen } : {}),
      ...(this.primed.has(browserId) ? { cookies: this.primed.get(browserId) } : {}),
      ...this.keptCookiesFor(browserId)
    }
    const instance = (this.deps.makeInstance ?? ((opts) => new HeadlessInstance(opts)))(options)
    // A phone attaching marks the card watched, so its next Chrome keeps page bodies from the first load.
    const mark = instance.markWatched?.bind(instance)
    if (mark) {
      instance.markWatched = async () => {
        this.deps.onCardWatched?.(browserId)
        await mark()
      }
    }
    return instance
  }

  /** The card's vault, for its next Chrome: restored before the first page loads (card-cookie-restore.ts). */
  private keptCookiesFor(browserId: string): { restoredCookies?: readonly VaultCookie[] } {
    try {
      const kept = this.deps.cookieVault?.load(browserId)
      return kept && kept.length > 0 ? { restoredCookies: kept } : {}
    } catch {
      return {}
    }
  }

  /**
   * A Chrome about to close hands its cookies to the vault — session cookies,
   * which Chrome itself drops at every start, above all. Bounded: a Chrome
   * that does not answer is closed anyway and the card's last vault stays.
   * Never throws: keeping cookies never holds up a stop or a quit.
   */
  private async keepCookies(browserId: string, instance: BrowserInstance): Promise<void> {
    const vault = this.deps.cookieVault
    if (!vault || !instance.getCookies) return
    const ms = this.deps.cookieCaptureMs ?? COOKIE_CAPTURE_MS
    const log = this.deps.log ?? ((line: string): void => console.error(line))
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), ms)
    })
    try {
      const cookies = await Promise.race([instance.getCookies(), late])
      if (cookies === 'late') {
        log(`cookie vault: card ${browserId}'s Chrome did not hand over its cookies within ${ms} ms; its last vault is kept`)
        return
      }
      vault.save(browserId, cookies)
    } catch (error) {
      log(`cookie vault: card ${browserId}'s cookies were not kept (${error instanceof Error ? error.message : 'error'})`)
    } finally {
      clearTimeout(timer)
    }
  }

  private handleExit(browserId: string, instance: BrowserInstance): void {
    if (this.instances.get(browserId) === instance) {
      this.instances.delete(browserId)
      this.backing.delete(browserId)
      this.deps.onInstanceGone?.(browserId)
    }
    const starting = this.starting.get(browserId)
    if (starting?.instance === instance) this.starting.delete(browserId)
    void instance.stop()
  }

  /** Stop a card's instance. `keep`: its Chrome's cookies go to the vault first (keepCookies); a deleted card's do not. */
  async remove(browserId: string, keep = true): Promise<void> {
    const pending = this.stopping.get(browserId)
    if (pending) return pending
    this.desired.delete(browserId)
    this.lastUsed.delete(browserId)
    const operation = (async (): Promise<void> => {
      const stopping: Array<Promise<unknown>> = []
      const starting = this.starting.get(browserId)
      if (starting) {
        this.starting.delete(browserId)
        stopping.push(starting.instance.stop())
        stopping.push(starting.promise.then(() => undefined))
      }
      const instance = this.instances.get(browserId)
      this.backing.delete(browserId)
      if (instance) {
        this.instances.delete(browserId)
        stopping.push((keep ? this.keepCookies(browserId, instance) : Promise.resolve()).then(() => instance.stop()))
      }
      await Promise.all(stopping)
      if (instance) this.deps.onInstanceGone?.(browserId)
    })()
    this.stopping.set(browserId, operation)
    try {
      await operation
    } finally {
      if (this.stopping.get(browserId) === operation) this.stopping.delete(browserId)
    }
  }

  /**
   * IDLE HIBERNATION (perf, 2026-12-20). A card's headless Chrome is about
   * 360 MB of the owner's memory (measured: 10 cards, 70 processes, 3.6 GB
   * footprint) whether or not anyone looks at it. A Chrome card nobody has
   * viewed or commanded for `idleMs` is stopped the way a workspace switch
   * stops one (remove: cookies to the vault, profile kept). Its node stays on
   * the canvas, and the next viewer or agent command starts it again through
   * get(), on the page the node remembers. A page someone is on right now
   * (inUse) counts as used this moment; a device that cannot say is never
   * stopped, and neither is anything but a plain Chrome page.
   * Returns the cards it stopped.
   */
  async hibernateIdle(idleMs: number): Promise<string[]> {
    if (this.shuttingDown) return []
    const now = (this.deps.now ?? Date.now)()
    const due: string[] = []
    for (const [id, instance] of this.instances) {
      if (this.stopping.has(id) || this.backing.get(id) !== 'chrome') continue
      const inUse = instance.inUse?.()
      if (inUse !== false) {
        if (inUse === true) this.touch(id)
        continue
      }
      const last = this.lastUsed.get(id)
      if (last === undefined) this.touch(id)
      else if (now - last >= idleMs) due.push(id)
    }
    const stopped: string[] = []
    for (const id of due) {
      // Asked again just before: a viewer or a command may have come meanwhile.
      const instance = this.instances.get(id)
      const last = this.lastUsed.get(id)
      if (!instance || instance.inUse?.() !== false || last === undefined) continue
      if ((this.deps.now ?? Date.now)() - last < idleMs) continue
      await this.remove(id).catch(() => undefined)
      stopped.push(id)
    }
    return stopped
  }

  /** Permanent node deletion: stop first, then remove its persistent profile. */
  async discard(browserId: string): Promise<void> {
    // Signed in for good only while the card exists: a stop or a workspace switch keeps it.
    this.primed.delete(browserId)
    await this.remove(browserId, false)
    await this.deps.deleteProfile?.(browserId)
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise
    this.shuttingDown = true
    const ids = new Set([...this.starting.keys(), ...this.instances.keys()])
    const pending = new Set(ids)
    const all = Promise.all(
      [...ids].map((id) =>
        this.remove(id)
          .catch(() => undefined)
          .finally(() => pending.delete(id))
      )
    ).then(() => 'done' as const)
    const ms = this.deps.shutdownBoundMs ?? SHUTDOWN_BOUND_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), ms)
    })
    this.shutdownPromise = Promise.race([all, late]).then((outcome) => {
      clearTimeout(timer)
      if (outcome === 'late') {
        const log = this.deps.log ?? ((line: string): void => console.error(line))
        log(`browser shutdown: ${[...pending].join(', ')} still stopping after ${ms} ms; the quit goes on without them`)
      }
    })
    this.desired.clear()
    return this.shutdownPromise
  }

  activeCount(): number {
    return this.instances.size
  }

  startingCount(): number {
    return this.starting.size
  }
}

/**
 * The device behind a card: one string per thing that would need its own
 * instance. A Chrome is one whatever page it is on; a vphone is its machine
 * (the bundle after it is an app on the same phone); every other use is its
 * whole address, roi included.
 */
export function backingOf(node: BrowserNodeData): string {
  const use = parseUseUrl(activeBrowserTab(node).url)
  if (!use) return 'chrome'
  return use.kind === 'vphone' ? `vphone://${use.name}` : useUrl(use)
}
