// Trusted agent-command adapter for node-owned headless browsers.
//
// This is intentionally separate from the LAN WebSocket input surface. Agent
// commands are local, authenticated through Cookrew's terminal socket and may
// evaluate page JavaScript; WS clients remain limited to sanitizeInput.

import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { BrowserNodeData, BrowserTab, CanvasNode } from '../shared/model'
import { activeBrowserTab, browserTabs } from '../shared/model'
import type { WorkspaceStore } from './store'
import { backingOf, type HeadlessBrowserManager } from './headless-browser-manager'
import type { BrowserInstance } from './browser-instance'
import { parseUseUrl } from '../shared/use-url'
import { LABEL_MAX, type UseSignal } from '../shared/use-signal'
import { handlesUseCommand, runUseCommand, shotName } from './use-commands'
import { NativeClickUnplaced, type NativePageDriver } from './native-page-driver'
import { browserDownloadsDir, downloadsReport, listDownloads } from './browser-downloads'
import type { EventActor } from './event-log'

export interface HeadlessBrowserCommandDeps {
  store: WorkspaceStore
  manager: HeadlessBrowserManager
  /** Add a card to a workspace; without one, to the canvas on screen. */
  /** `actor`: who asked for the card (socket-server.ts · agentActorOf), so its `browser.created` is theirs. */
  addNode: (node: CanvasNode, workspaceId?: string, actor?: EventActor) => CanvasNode
  updateNode: (id: string, patch: Partial<CanvasNode>) => CanvasNode | undefined
  connectNodes: (aId: string, bId: string) => void
  /** Every acting command, as the cursor the owner watches (shared/use-signal.ts). */
  onUse?: (signal: UseSignal) => void
  /** Where `screenshot` without a file name saves. */
  shotsDir?: string
  /** Where the cards' download directories are. Absent: ~/.cookrew/downloads. */
  downloadsRoot?: string
  now?: () => number
  /**
   * The card a name means for THIS caller (browser-reach.ts) — its own
   * workspace first, whatever the window shows. Absent: the canvas on screen.
   */
  resolveBrowser?: (name: string, terminalId: string) => BrowserNodeData | undefined
  /** The workspace holding a terminal, where its new cards go. Absent: on screen. */
  homeOf?: (terminalId: string) => string | undefined
  /**
   * The card's page in the desktop's own web view, while the desktop holds it
   * (native-page-driver.ts): the page verbs act there instead of in its Chrome.
   */
  nativePage?: (card: string, url: string) => NativePageDriver | null
}

/** What the page verbs need of a page: a card's Chrome, or the desktop's web view of it. */
interface PageDriver {
  evaluate(expression: string): Promise<unknown>
  clickAt?(x: number, y: number): Promise<void>
  pageInfo(): Promise<{ url: string; title: string; viewport: string }>
  navigate?(url: string): Promise<void>
}

/** The verbs that act on the page itself, and so act in the desktop's web view while it holds the card. */
const NATIVE_VERBS = new Set(['snapshot', 'info', 'click', 'fill', 'type', 'key', 'text', 'html', 'evaluate', 'scroll', 'screenshot', 'tap'])

/** The centre of the element a selector names, in viewport points — where the cursor goes for a DOM action. */
/**
 * Where a DOM action lands: the element (by selector, ref, or the words on it,
 * as click finds it), its centre, its box and a few words naming it, in
 * viewport points. What the cursor over the card points at (use-signal.ts).
 */
export const CENTER_OF = (selector: string): string => `(() => {
  const el = (${selectorFor(selector)}) || (${byText(selector)})
  if (!el) return null
  const r = el.getBoundingClientRect()
  // A page may name what an action holds: the nearest [data-use-target] is the
  // thing outlined (a TODO's whole row, not its command input) and its
  // data-use-label is what the cursor's chip says ("L3 · Fix the login").
  const target = el.closest('[data-use-target]')
  const own = target ? (target.getAttribute('data-use-label') || '').replace(/\\s+/g, ' ').trim() : ''
  const b = own ? target.getBoundingClientRect() : r
  const id = el.id ? '#' + el.id : ''
  const words = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText || el.value || '').replace(/\\s+/g, ' ').trim()
  const label = (own || (el.tagName.toLowerCase() + id + (words ? ' "' + words.slice(0, 32) + '"' : ''))).slice(0, ${LABEL_MAX})
  return {
    x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: innerWidth, h: innerHeight,
    box: { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) },
    label, own: !!own
  }
})()`

const SNAPSHOT_SCRIPT = `(() => {
  // A DROPDOWN'S OPTIONS ARE PART OF THE PAGE a person can click: many selects
  // (Aliyun's firewall protocol, Cloudflare's zone picker) are a div of
  // role="option" items, or plain list items, that no other selector here
  // matched — the snapshot offered no ref for them and click-by-text found
  // nothing (2026-11-28). They are listed like any other control.
  const SALIENT = 'a,button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[role="option"],[role="menuitem"],[role="menuitemcheckbox"],[role="combobox"],[role="listbox"],[role="checkbox"],[onclick],h1,h2,h3,label,summary,li[role],[data-value],option'
  const out = []
  let n = 0
  for (const el of document.querySelectorAll(SALIENT)) {
    const rect = el.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) continue
    if (rect.bottom < 0 || rect.top > innerHeight * 3) continue
    n += 1
    const ref = 'e' + n
    el.setAttribute('data-cookrew-ref', ref)
    const tag = el.tagName.toLowerCase()
    const text = (el.innerText || el.value || el.placeholder || el.getAttribute('aria-label') || '')
      .trim().replace(/\\s+/g, ' ').slice(0, 60)
    const attrs = []
    if (tag === 'input') attrs.push('type=' + (el.type || 'text'))
    if (tag === 'a' && el.href) attrs.push('href=' + el.href.slice(0, 80))
    if (document.activeElement === el) attrs.push('*focused*')
    out.push('@' + ref + ' ' + tag + ' "' + text + '"' + (attrs.length ? ' ' + attrs.join(' ') : '') +
      ' [' + Math.round(rect.x) + ',' + Math.round(rect.y) + ' ' + Math.round(rect.width) + 'x' + Math.round(rect.height) + ']')
  }
  return 'viewport: ' + innerWidth + 'x' + innerHeight + '  url: ' + location.href + '  title: ' + document.title + '\\n' + out.join('\\n')
})()`

/**
 * Set a form field's value the way a keystroke does.
 *
 * React (and every framework copying its value tracker) keeps an OWN `value`
 * accessor on a controlled input that records each write. A plain
 * `el.value = x` goes through it, so the `input` event that follows compares
 * equal, onChange never fires, the framework's state stays empty and its next
 * render puts the empty value back — the Solis login e-mail that emptied
 * itself between two commands (2026-11-04). Writing through the PROTOTYPE's
 * setter skips the tracker. Anything without a native value setter (a
 * contenteditable) keeps the plain assignment.
 */
const SET_VALUE = `((el, value) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
    : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype
    : el instanceof HTMLInputElement ? HTMLInputElement.prototype : null
  const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : undefined
  if (setter) setter.call(el, value)
  else el.value = value
})`

/**
 * The element whose own visible text is exactly `want`, or the smallest such
 * element: a dropdown item, a menu row, a plain div that a framework listens on.
 * Clicking by what is written on it is how a person picks one (2026-11-28).
 */
function byText(want: string): string {
  return `(() => {
    const want = ${JSON.stringify(want)}.trim()
    if (want.length === 0) return null
    const hits = []
    for (const el of document.querySelectorAll('body *')) {
      const own = (el.innerText ?? '').trim()
      if (own !== want) continue
      const r = el.getBoundingClientRect()
      if (r.width < 2 || r.height < 2) continue
      hits.push({ el, size: own.length, kids: el.childElementCount, area: r.width * r.height })
    }
    hits.sort((a, b) => a.size - b.size || a.kids - b.kids || a.area - b.area)
    return hits.length > 0 ? hits[0].el : null
  })()`
}

function selectorFor(selector: string): string {
  if (selector.startsWith('@')) {
    return `document.querySelector('[data-cookrew-ref="${selector.slice(1)}"]')`
  }
  if (/^\d+,\d+$/.test(selector)) {
    const [x, y] = selector.split(',')
    return `document.elementFromPoint(${x}, ${y})`
  }
  // Not every name a person reads on screen is a CSS selector (a menu item that
  // says "cookrew.dev" once threw an invalid-selector error): a selector this
  // page cannot parse is simply no match, and click falls back to the text.
  return `(() => { try { return document.querySelector(${JSON.stringify(selector)}) } catch { return null } })()`
}

async function withElement(
  instance: Pick<PageDriver, 'evaluate'>,
  selector: string,
  action: string
): Promise<string> {
  const result = await instance.evaluate(`(() => {
    const el = ${selectorFor(selector)}
    if (!el) return '__COOKREW_NOT_FOUND__'
    ${action}
  })()`)
  if (result === '__COOKREW_NOT_FOUND__') {
    throw new Error(`Element '${selector}' not found - re-run snapshot`)
  }
  return typeof result === 'string' ? result : JSON.stringify(result) ?? 'OK'
}

export class HeadlessBrowserCommandEngine {
  constructor(private readonly deps: HeadlessBrowserCommandDeps) {}

  async run(args: string[], terminalId: string, actor?: EventActor): Promise<string> {
    const [sub, ...rest] = args
    if (sub === 'create') return this.create(rest, terminalId, actor)

    const browserName = rest[0]
    if (!browserName) throw new Error(`Usage: cookrew browser ${sub} "Browser" ...`)
    const node = this.findBrowser(browserName, terminalId)
    if (sub === 'tabs') return this.runTabCommand(sub, node, rest.slice(1))
    if (sub === 'downloads') return this.downloads(node)

    // ANOTHER DEVICE IS A NEW ADDRESS FOR THE CARD, not a page for the old device
    // to open: the card's tab is re-addressed and the manager swaps the instance
    // (its viewers redial onto the new one). Before any instance is asked for: a
    // page card on a machine with no Chrome has none, and this needs none.
    if (sub === 'navigate' && rest[1] !== undefined && parseUseUrl(rest[1]) !== null) {
      const url = rest[1]
      const readdressed = withActiveUrl(node, url)
      if (backingOf(readdressed) !== backingOf(node)) {
        this.deps.onUse?.({ agent: terminalId, card: node.id, use: 'browser', verb: 'navigate', point: null, viewport: null, at: (this.deps.now ?? Date.now)() })
        const updated = this.patch(node.id, { url, tabs: readdressed.tabs })
        await this.deps.manager.syncNode(updated)
        return `Re-addressed to ${url}`
      }
    }

    // THE DESKTOP'S WEB VIEW HOLDS THE CARD: the owner watches that page, so
    // the agent's hand is there, and the card's Chrome is left alone (one
    // engine at a time: a form is never submitted twice).
    const native = NATIVE_VERBS.has(sub) ? (this.deps.nativePage?.(node.id, activeBrowserTab(node).url) ?? null) : null
    if (native) return this.runNative(sub, rest.slice(1), node, terminalId, native, browserName)

    const instance = await this.requireInstance(node)
    const releaseViewport = await instance.beginAgentViewportActivity()
    try {
      if (TAB_COMMANDS.has(sub)) return this.runTabCommand(sub, node, rest.slice(1))
      const params = rest.slice(1)
      const target = parseUseUrl(activeBrowserTab(node).url)
      if (handlesUseCommand(sub, instance)) {
        return await runUseCommand(sub, params, instance, {
          agent: terminalId,
          card: node.id,
          cardName: node.name,
          target,
          shotsDir: this.deps.shotsDir ?? '/tmp/cookrew-shots',
          now: this.deps.now ?? Date.now,
          emit: (signal) => this.deps.onUse?.(signal)
        })
      }
      if (sub === 'click' || sub === 'fill' || (sub === 'type' && params.length > 1)) {
        await this.signalAt(instance, node.id, terminalId, sub, params[0])
      } else {
        // EVERY command on a card is the agent operating it, reads included (owner 12-09): the
        // desktop shows the artifact being worked as a picture while its commands come
        // (rail_pip.go), and what it is doing is the command's own name.
        this.deps.onUse?.({ agent: terminalId, card: node.id, use: 'browser', verb: sub, point: null, viewport: null, at: (this.deps.now ?? Date.now)() })
      }
      return await this.onPage(sub, params, instance, browserName)
    } finally {
      releaseViewport()
    }
  }

  /** A page verb, on whichever engine holds the card. */
  private async onPage(sub: string, params: string[], instance: PageDriver, browserName: string): Promise<string> {
    switch (sub) {
      case 'snapshot':
        return String(await instance.evaluate(SNAPSHOT_SCRIPT))
      case 'navigate': {
        const url = params[0]
        if (!url) throw new Error(`Usage: cookrew browser navigate "${browserName}" URL`)
        // A web address on a phone still opens in the phone's browser.
        if (!instance.navigate) throw new Error(`navigate is the card's own; it is not done in a web view`)
        await instance.navigate(url)
        return `Navigated to ${url}`
      }
      case 'info': {
        const info = await instance.pageInfo()
        return `url: ${info.url}\ntitle: ${info.title}\nviewport: ${info.viewport}`
      }
      case 'click': {
        // A ref, a point, a selector — or, when none matches, the words on it:
        // a dropdown item is usually no ref of its own until it is listed,
        // and its name is what a person clicks by (2026-11-28).
        const arg = params[0] ?? ''
        const where = await instance.evaluate(`(() => {
          const el = (${selectorFor(arg)}) || (${byText(arg)})
          if (!el) return null
          const box = el.getBoundingClientRect()
          const x = Math.round(box.x + box.width / 2)
          const y = Math.round(box.y + box.height / 2)
          return { x, y, inView: x >= 0 && y >= 0 && x < innerWidth && y < innerHeight }
        })()`)
        if (where === null || where === undefined) {
          throw new Error(`Element '${arg}' not found - re-run snapshot`)
        }
        const point = where as { x: number; y: number; inView: boolean }
        // A REAL press where the device can send one: swas-select (Aliyun's
        // selects) and most popper menus open on a trusted mousedown only,
        // and a script-dispatched one is ignored (2026-11-28). Only inside the
        // viewport, though: a press lands on whatever is at that point, and
        // outside it that is nothing (Aliyun's command drawer docks off the
        // left edge, 2026-11-29), so such an element is clicked through the page.
        if (instance.clickAt && point.inView) {
          try {
            await instance.clickAt(point.x, point.y)
            return 'Clicked'
          } catch (error) {
            // A web view loaded but not on screen has no point to press: the page clicks it.
            if (!(error instanceof NativeClickUnplaced)) throw error
          }
        }
        const result = await instance.evaluate(`(() => {
          const el = (${selectorFor(arg)}) || (${byText(arg)})
          if (!el) return '__COOKREW_NOT_FOUND__'
          const box = el.getBoundingClientRect()
          const at = { bubbles: true, cancelable: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, view: window }
          el.dispatchEvent(new MouseEvent('mousedown', at))
          el.dispatchEvent(new MouseEvent('mouseup', at))
          el.click()
          return 'Clicked'
        })()`)
        if (result === '__COOKREW_NOT_FOUND__') {
          throw new Error(`Element '${arg}' not found - re-run snapshot`)
        }
        return String(result)
      }
      case 'fill':
        return withElement(
          instance,
          params[0],
          `el.focus(); ${SET_VALUE}(el, ${JSON.stringify(params[1] ?? '')});
           el.dispatchEvent(new Event('input', { bubbles: true }));
           el.dispatchEvent(new Event('change', { bubbles: true }));
           return 'Filled'`
        )
      case 'type':
        return withElement(
          instance,
          params.length > 1 ? params[0] : ':focus',
          `el.focus(); ${SET_VALUE}(el, (el.value || '') + ${JSON.stringify(params[params.length - 1] ?? '')});
           el.dispatchEvent(new Event('input', { bubbles: true }));
           return 'Typed'`
        )
      case 'key':
        return String(
          await instance.evaluate(`(() => {
            const key = ${JSON.stringify(params[0] ?? 'Enter')}
            const el = document.activeElement || document.body
            for (const type of ['keydown', 'keypress', 'keyup']) {
              el.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true }))
            }
            if (key === 'Enter' && el.form) el.form.requestSubmit()
            return 'Pressed ' + key
          })()`)
        )
      case 'text':
        return withElement(instance, params[0] ?? 'body', 'return el.innerText.slice(0, 20000)')
      case 'html':
        return String(
          await instance.evaluate('document.documentElement.outerHTML.slice(0, 100000)')
        )
      case 'evaluate':
        return String(await instance.evaluate(params[0] ?? ''))
      case 'scroll': {
        const direction = params[0] ?? 'down'
        const amount = Number.parseInt(params[1] ?? '300', 10)
        const [dx, dy] =
          direction === 'down'
            ? [0, amount]
            : direction === 'up'
              ? [0, -amount]
              : direction === 'right'
                ? [amount, 0]
                : [-amount, 0]
        await instance.evaluate(`scrollBy(${dx}, ${dy})`)
        return `Scrolled ${direction} ${amount}`
      }
      default:
        throw new Error(`Unknown browser command '${sub}'`)
    }
  }

  /** A page verb in the desktop's web view of the card (native-page-driver.ts). */
  private async runNative(sub: string, params: string[], node: BrowserNodeData, agent: string, page: NativePageDriver, browserName: string): Promise<string> {
    const now = this.deps.now ?? Date.now
    if (sub === 'screenshot') {
      const shot = await page.capture()
      const file = path.join(this.deps.shotsDir ?? '/tmp/cookrew-shots', shotName(params[0], { cardName: node.name, now }))
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, Buffer.from(shot.jpeg, 'base64'))
      const viewport = { width: shot.width, height: shot.height }
      this.deps.onUse?.({ agent, card: node.id, use: 'browser', verb: 'look', point: null, viewport, at: now() })
      return `${file}\nscreen: ${shot.width}x${shot.height} points — tap, swipe and scroll take points in this space (the image may be larger; scale its pixels down to ${shot.width} wide)`
    }
    if (sub === 'tap') {
      const [x, y] = tapPoint(params)
      const info = await page.pageInfo()
      const [w, h] = info.viewport.split('x').map(Number)
      this.deps.onUse?.({ agent, card: node.id, use: 'browser', verb: 'tap', point: { x, y }, viewport: { width: w, height: h }, at: now() })
      try {
        await page.clickAt(x, y)
      } catch (error) {
        if (!(error instanceof NativeClickUnplaced)) throw error
        await page.evaluate(`document.elementFromPoint(${x}, ${y})?.click()`)
      }
      return `Tapped (${x}, ${y}) on ${info.viewport}`
    }
    if (sub === 'click' || sub === 'fill' || (sub === 'type' && params.length > 1)) {
      await this.signalAt(page, node.id, agent, sub, params[0])
    }
    return this.onPage(sub, params, page, browserName)
  }

  private async create(params: string[], terminalId: string, actor?: EventActor): Promise<string> {
    const [url, requestedName] = params
    if (!url) throw new Error('Usage: cookrew browser create URL ["Name"] [--workspace <name>] [--new]')
    // The card goes to the caller's own workspace (homeOf), on screen or not,
    // anchored beside its caller and wired to it. A caller no workspace holds
    // at all — a terminal resolved from the durable registry after a reboot —
    // has no position to anchor to and cannot own an edge, so its browser is
    // created on the canvas on screen, unconnected, and says so, instead of
    // writing an edge to an id that exists nowhere.
    const home = this.deps.homeOf?.(terminalId)
    const terminal =
      this.deps.store.node(terminalId) ??
      (home === undefined ? undefined : this.deps.store.nodeAcrossWorkspaces?.(terminalId)?.node)
    const base = terminal?.position ?? { x: 0, y: 0 }
    const width = terminal?.size.width ?? 640
    const id = randomUUID()
    const tab: BrowserTab = { id: randomUUID(), url, title: '' }
    const node: BrowserNodeData = {
      kind: 'browser',
      id,
      name: requestedName || 'Browser',
      url,
      tabs: [tab],
      activeTabId: tab.id,
      position: { x: base.x + width + 80, y: base.y },
      size: { width: 720, height: 560 }
    }
    const added = this.deps.addNode(node, home, actor) as BrowserNodeData
    if (terminal) this.deps.connectNodes(terminalId, added.id)
    await this.deps.manager.syncNode(added)
    return terminal
      ? `Created browser "${added.name}"`
      : `Created browser "${added.name}" (not connected: your terminal is not a node in this workspace)`
  }

  /** The cursor for a DOM action: the element's centre. Best effort — a miss never blocks the action. */
  private async signalAt(instance: Pick<PageDriver, 'evaluate'>, card: string, agent: string, verb: string, selector: string | undefined): Promise<void> {
    if (!this.deps.onUse || !selector) return
    type Center = { x: number; y: number; w: number; h: number; box?: UseSignal['box']; label?: string; own?: boolean }
    const at = await instance.evaluate(CENTER_OF(selector)).then(
      (value) => (value ?? null) as Center | null,
      () => null
    )
    this.deps.onUse({
      agent,
      card,
      use: 'browser',
      verb,
      point: at ? { x: at.x, y: at.y } : null,
      viewport: at ? { width: at.w, height: at.h } : null,
      box: at?.box ?? null,
      label: at?.label ?? null,
      ...(at?.own ? { own: true } : {}),
      at: (this.deps.now ?? Date.now)()
    })
  }

  private findBrowser(name: string, terminalId: string): BrowserNodeData {
    const node = this.deps.resolveBrowser
      ? this.deps.resolveBrowser(name, terminalId)
      : this.deps.store.nodeByName(name, 'browser')
    if (!node || node.kind !== 'browser') {
      throw new Error(`Browser '${name}' not found. Run 'cookrew list'.`)
    }
    return node
  }

  /** Answered from disk: asking what a sleeping card saved must not wake its Chrome. */
  private downloads(node: BrowserNodeData): string {
    const dir = browserDownloadsDir(node.id, this.deps.downloadsRoot)
    const arriving = this.deps.manager.peek(node.id)?.activeDownloads?.() ?? []
    return downloadsReport(dir, listDownloads(dir), arriving)
  }

  private async requireInstance(node: BrowserNodeData): Promise<BrowserInstance> {
    const instance = await this.deps.manager.syncNode(node)
    if (!instance) throw new Error(`Headless browser '${node.name}' is unavailable`)
    return instance
  }

  private async runTabCommand(
    sub: string,
    node: BrowserNodeData,
    params: string[]
  ): Promise<string> {
    const tabs = browserTabs(node)
    const active = activeBrowserTab(node)
    if (sub === 'tabs') {
      return tabs
        .map(
          (tab, index) =>
            `${index + 1}. ${tab.title || '(untitled)'} - ${tab.url}${tab.id === active.id ? ' (active)' : ''}`
        )
        .join('\n')
    }

    if (sub === 'tab-new') {
      const url = params[0]
      if (!url) throw new Error(`Usage: cookrew browser tab-new "${node.name}" URL`)
      const tab: BrowserTab = { id: randomUUID(), url, title: '' }
      const updated = this.patch(node.id, {
        tabs: [...tabs, tab],
        activeTabId: tab.id,
        url
      })
      await this.deps.manager.syncNode(updated)
      return `Opened tab ${tabs.length + 1} (${url})`
    }

    const index = Number.parseInt(params[0] ?? '', 10)
    if (!Number.isInteger(index) || index < 1 || index > tabs.length) {
      throw new Error(
        `Usage: cookrew browser ${sub} "${node.name}" N (1-${tabs.length}, see 'cookrew browser tabs')`
      )
    }
    const target = tabs[index - 1]

    if (sub === 'tab-select') {
      const updated = this.patch(node.id, { activeTabId: target.id, url: target.url })
      await this.deps.manager.syncNode(updated)
      return `Switched to tab ${index} (${target.url})`
    }

    if (sub === 'tab-close') {
      if (tabs.length === 1) throw new Error('Cannot close the last tab - close the browser instead')
      const remaining = tabs.filter((tab) => tab.id !== target.id)
      const nextActive =
        target.id === active.id
          ? remaining[Math.min(index - 1, remaining.length - 1)]
          : active
      const updated = this.patch(node.id, {
        tabs: remaining,
        activeTabId: nextActive.id,
        url: nextActive.url
      })
      await this.deps.manager.syncNode(updated)
      return `Closed tab ${index}`
    }

    throw new Error(`Unknown browser command '${sub}'`)
  }

  private patch(id: string, patch: Partial<BrowserNodeData>): BrowserNodeData {
    const updated = this.deps.updateNode(id, patch as Partial<CanvasNode>)
    if (!updated || updated.kind !== 'browser') throw new Error('Browser node disappeared')
    return updated
  }
}

const TAB_COMMANDS = new Set(['tabs', 'tab-new', 'tab-select', 'tab-close'])

/** `tap "Card" 120 340` or `120,340`: whole viewport points. */
function tapPoint(params: readonly string[]): [number, number] {
  const [xs, ys] = (params[0] ?? '').includes(',') ? (params[0] ?? '').split(',') : [params[0], params[1]]
  const x = Number(xs)
  const y = Number(ys)
  if (xs === undefined || ys === undefined || xs.trim() === '' || ys.trim() === '' || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
    throw new Error('tap takes a point: X Y in viewport points (run screenshot to see the page)')
  }
  return [Math.round(x), Math.round(y)]
}

/** The card with its active tab pointed at `url` — what it would be, re-addressed. */
export function withActiveUrl(node: BrowserNodeData, url: string): BrowserNodeData {
  const active = activeBrowserTab(node)
  return { ...node, url, tabs: browserTabs(node).map((tab) => (tab.id === active.id ? { ...tab, url, title: '' } : tab)) }
}
