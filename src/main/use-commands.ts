import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseUseUrl, type Use, type UseTarget } from '../shared/use-url'
import type { UsePoint, UseSignal } from '../shared/use-signal'
import type { BrowserInstance } from './browser-instance'
import type { Gesture } from './vphone-input'
import { machineCopy } from '../shared/machine-words'
import { LABEL_MAX } from '../shared/use-signal'
import type { UseSource, UseSourceList } from '../shared/use-sources'
import type { ElementAction, ElementOutcome } from './pixel-instance'
import { BASIC_KEYS, MENU_ASK, axActionName, comboMods, isElementRef, parseKeyCombo, refName, type AxElementRef, type KeyCombo } from './mac-ax'

/**
 * THE AGENT'S HAND ON A SCREEN CARD (computer, phone, hardware use).
 *
 * A web card is driven through its DOM (headless-browser-command.ts). A
 * screen has no DOM — the agent looks at it and points:
 *
 *   cookrew browser screenshot "Card" [name.jpg]  the screen, saved under the shots folder; says the coordinate space
 *   cookrew browser snapshot "Card"               on a Mac: the window's controls with refs (e1…), and a screenshot
 *   cookrew browser click "Card" e5               press a control through accessibility: the pointer does not move
 *   cookrew browser fill "Card" e3 TEXT           set a field's (or a slider's) value, wherever focus is
 *   cookrew browser menu "Card" e5                its context menu (AXShowMenu)
 *   cookrew browser action "Card" e5 Increment    any action the control lists
 *   cookrew browser tap "Card" X Y                a tap or click at viewport points
 *   cookrew browser swipe "Card" X1 Y1 X2 Y2 [ms] a swipe or drag
 *   cookrew browser type "Card" TEXT              typed into whatever has focus
 *   cookrew browser key "Card" cmd+s              a key or a combo; exit 3 when its menu item is disabled
 *   cookrew browser scroll "Card" down [AMOUNT]   at the middle of the screen
 *   cookrew browser status "Card"                 live, offline and why, or resting
 *
 * `tap`, `swipe` and `screenshot` work on a web card too — a pointed click
 * at a canvas app is sometimes the only click there is. Every acting
 * command mints a UseSignal with the point it acted at, which is the cursor
 * the owner watches move over the card; a ref's carries the control's box
 * and name too, so the owner sees what was pressed and not only where.
 */

export interface UseCommandContext {
  readonly agent: string
  readonly card: string
  readonly cardName: string
  readonly target: UseTarget | null
  readonly shotsDir: string
  readonly now: () => number
  readonly emit: (signal: UseSignal) => void
}

const POINTED = new Set(['tap', 'swipe'])
const SCREEN_ONLY = new Set(['type', 'key', 'scroll', 'status', 'snapshot', 'fill', 'menu', 'action'])

/** Whether `sub` is answered here for this card (a screen card answers more than a web card does). */
export function handlesUseCommand(sub: string, instance: BrowserInstance): boolean {
  if (POINTED.has(sub) || sub === 'screenshot') return true
  return typeof instance.act === 'function' && (SCREEN_ONLY.has(sub) || sub === 'click')
}

const number = (raw: string | undefined, what: string): number => {
  const n = Number(raw)
  if (raw === undefined || raw.trim() === '' || !Number.isFinite(n)) throw new Error(`${what} must be a number`)
  return n
}

/** `120 340` or `120,340` → a point inside the viewport. */
function pointFrom(params: readonly string[], at: number, viewport: { width: number; height: number }): { point: UsePoint; used: number } {
  const first = params[at] ?? ''
  const [xs, ys, used] = first.includes(',') ? [...first.split(','), 1] : [first, params[at + 1], 2]
  const x = number(String(xs), 'x')
  const y = number(ys === undefined ? undefined : String(ys), 'y')
  if (x < 0 || y < 0 || x > viewport.width || y > viewport.height) {
    throw new Error(`(${x}, ${y}) is outside the screen — it is ${viewport.width}x${viewport.height} points; run screenshot to see it`)
  }
  return { point: { x, y }, used: Number(used) }
}

const useOf = (target: UseTarget | null): Use => target?.use ?? 'browser'

function signal(ctx: UseCommandContext, verb: string, point: UsePoint | null, viewport: { width: number; height: number }, on?: AxElementRef): void {
  const element = on?.box ? { box: { ...on.box }, label: on.label.slice(0, LABEL_MAX) } : {}
  ctx.emit({ agent: ctx.agent, card: ctx.card, use: useOf(ctx.target), verb, point, viewport: { ...viewport }, ...element, at: ctx.now() })
}

const middleOf = (ref: AxElementRef): UsePoint | null =>
  ref.box ? { x: Math.round(ref.box.x + ref.box.width / 2), y: Math.round(ref.box.y + ref.box.height / 2) } : null

/** A ref verb on a card that lists its controls; a sentence that says what to do instead on one that does not. */
async function onElement(
  instance: BrowserInstance,
  ctx: UseCommandContext,
  verb: string,
  word: string | undefined,
  action: ElementAction,
  value?: string
): Promise<{ ref: AxElementRef; outcome: ElementOutcome }> {
  if (!instance.actOnElement || !instance.hasElements) {
    throw new Error(`${verb} by ref needs a screen that lists its controls (a Mac window or display): here, use screenshot and tap X Y`)
  }
  if (!isElementRef(word)) throw new Error(`Usage: cookrew browser ${verb} "${ctx.cardName}" e5${action.kind === 'fill' ? ' TEXT' : action.kind === 'action' ? ' Increment' : ''} — refs come from snapshot`)
  const done = await instance.actOnElement(refName(word), action, value)
  signal(ctx, verb, middleOf(done.ref), instance.viewport, done.ref)
  return done
}

const named = (ref: AxElementRef, word: string): string => `${refName(word)} (${ref.label})`
const handNote = (outcome: ElementOutcome): string =>
  outcome.how === 'accessibility' ? 'through accessibility — the pointer did not move' : 'it has no press of its own, so it was clicked at its middle (the pointer moved)'

/** Press and release as the CDP literals every instance takes — what a web card's pointed click is. */
function mouseClick(instance: BrowserInstance, p: UsePoint): void {
  const base = { x: p.x, y: p.y, button: 'left', clickCount: 1 }
  instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y })
  instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mousePressed', ...base })
  instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base })
}

async function act(instance: BrowserInstance, gestures: Gesture[]): Promise<void> {
  if (!instance.act) throw new Error('this card is a web page: use click, fill and type with a selector from snapshot')
  await instance.act(gestures)
}

export async function runUseCommand(
  sub: string,
  params: readonly string[],
  instance: BrowserInstance,
  ctx: UseCommandContext
): Promise<string> {
  const viewport = instance.viewport
  const size = `${viewport.width}x${viewport.height}`
  switch (sub) {
    case 'status': {
      await instance.check?.()
      const status = instance.status
      if (!status) return 'live'
      return status.message ? `${status.state}: ${status.message}` : status.state
    }
    case 'screenshot':
    case 'snapshot': {
      const jpeg = await (instance.look?.() ?? instance.snapshot())
      if (!jpeg) {
        const why = instance.status?.message
        throw new Error(why ? `no frame yet — ${why}` : 'no frame yet; try again in a moment')
      }
      // After the look: a card that rested only learns the screen's size now.
      const seen = instance.viewport
      const file = path.join(ctx.shotsDir, shotName(sub === 'screenshot' ? params[0] : undefined, ctx))
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, Buffer.from(jpeg, 'base64'))
      signal(ctx, 'look', null, seen)
      const shot = `${file}\nscreen: ${seen.width}x${seen.height} points — tap, swipe and scroll take points in this space (the image may be larger; scale its pixels down to ${seen.width} wide)`
      if (sub === 'screenshot' || !instance.hasElements || !instance.elements) return shot
      return `${await elementsText(instance, ctx)}\n\n${shot}`
    }
    case 'tap':
    case 'click': {
      if (sub === 'click' && isElementRef(params[0])) {
        const { ref, outcome } = await onElement(instance, ctx, 'click', params[0], { kind: 'click' })
        return `Pressed ${named(ref, params[0])}, ${handNote(outcome)}`
      }
      const { point } = pointFrom(params, 0, viewport)
      signal(ctx, sub, point, viewport)
      if (instance.act) await act(instance, [{ method: 'input.tap', params: { x: Math.round(point.x), y: Math.round(point.y) } }])
      else mouseClick(instance, point)
      return `Tapped (${point.x}, ${point.y}) on ${size}`
    }
    case 'swipe': {
      const from = pointFrom(params, 0, viewport)
      const to = pointFrom(params, from.used, viewport)
      const msRaw = params[from.used + to.used]
      const ms = msRaw === undefined ? 300 : Math.min(Math.max(number(msRaw, 'ms'), 50), 5000)
      signal(ctx, 'swipe', to.point, viewport)
      if (instance.act) {
        await act(instance, [
          { method: 'input.swipe', params: { x1: Math.round(from.point.x), y1: Math.round(from.point.y), x2: Math.round(to.point.x), y2: Math.round(to.point.y), seconds: ms / 1000 } }
        ])
      } else {
        const press = { button: 'left', clickCount: 1 }
        instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.point.x, y: from.point.y, ...press })
        instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mouseMoved', x: to.point.x, y: to.point.y, button: 'left' })
        instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.point.x, y: to.point.y, ...press })
      }
      return `Swiped (${from.point.x}, ${from.point.y}) → (${to.point.x}, ${to.point.y}) in ${ms} ms`
    }
    case 'type': {
      const text = params[params.length - 1]
      if (!text) throw new Error(`Usage: cookrew browser type "${ctx.cardName}" TEXT`)
      signal(ctx, 'type', null, viewport)
      await act(instance, [{ method: /^[\x20-\x7e]+$/.test(text) ? 'input.type' : 'input.paste', params: { text } }])
      return `Typed ${text.length} characters`
    }
    case 'key': {
      const said = params[0] ?? 'Enter'
      const gesture = keyGesture(said, instance, ctx)
      signal(ctx, 'key', null, viewport)
      await act(instance, [gesture])
      return `Pressed ${said}`
    }
    case 'fill': {
      const value = params[1]
      if (value === undefined) throw new Error(`Usage: cookrew browser fill "${ctx.cardName}" e3 TEXT — refs come from snapshot`)
      const { ref, outcome } = await onElement(instance, ctx, 'fill', params[0], { kind: 'fill' }, value)
      const now = outcome.value
      const landed = now === undefined || now === null || String(now) === value ? '' : ` — it now reads ${JSON.stringify(String(now))}`
      return `Set ${named(ref, params[0] ?? '')} to ${JSON.stringify(value)}, through accessibility${landed}`
    }
    case 'menu': {
      const { ref } = await onElement(instance, ctx, 'menu', params[0], { kind: 'menu' })
      return `Opened the menu of ${named(ref, params[0] ?? '')}: take a snapshot to see its items`
    }
    case 'action': {
      const word = params[1]
      if (!word) throw new Error(`Usage: cookrew browser action "${ctx.cardName}" e5 Increment|Decrement|Confirm|Cancel|Pick|Raise|ShowMenu`)
      const name = axActionName(word)
      const { ref } = await onElement(instance, ctx, 'action', params[0], { kind: 'action', name })
      return `Did ${name} on ${named(ref, params[0] ?? '')}`
    }
    case 'scroll': {
      // A ref anywhere after the direction scrolls what is under that control (a list, a pane), not the middle.
      const at = params.slice(1).find(isElementRef)
      const rest = params.slice(1).filter((p) => !isElementRef(p))
      const direction = params[0] ?? 'down'
      const amount = rest[0] === undefined ? Math.round(viewport.height / 2) : number(rest[0], 'amount')
      const ref = at === undefined ? null : instance.elementRef?.(refName(at))
      if (at !== undefined && !ref) throw new Error(`No ${refName(at)} in the latest snapshot: take a snapshot first`)
      const middle = ref ? middleOf(ref) : null
      if (ref && !middle) throw new Error(`${refName(at ?? '')} is not on screen: scroll the card first, then snapshot again`)
      const center = middle ?? { x: Math.round(viewport.width / 2), y: Math.round(viewport.height / 2) }
      const dy = direction === 'down' ? amount : direction === 'up' ? -amount : 0
      const dx = direction === 'right' ? amount : direction === 'left' ? -amount : 0
      if (dx === 0 && dy === 0) throw new Error('scroll takes up, down, left or right')
      signal(ctx, 'scroll', center, viewport, ref ?? undefined)
      const gesture: Gesture =
        ctx.target?.use === 'computer'
          ? { method: 'input.scroll', params: { ...center, dx, dy } }
          : {
              method: 'input.swipe',
              params: { x1: center.x, y1: center.y, x2: center.x - dx, y2: Math.min(Math.max(center.y - dy, 0), viewport.height), seconds: 0.3 }
            }
      await act(instance, [gesture])
      return `Scrolled ${direction} ${amount}${ref && at ? ` over ${named(ref, at)}` : ''}`
    }
    default:
      throw new Error(`Unknown browser command '${sub}'`)
  }
}

/**
 * `key`'s word as one gesture. A Mac takes any combo, and asks its menu bar
 * first (exit 3 when the item is greyed out). Elsewhere a computer takes the
 * named keys and ⌘/Ctrl with a letter or digit (each hand sends Ctrl there),
 * and a phone the named keys only: never a modifier silently dropped.
 */
export function keyGesture(said: string, instance: Pick<BrowserInstance, 'keyCombos'>, ctx: Pick<UseCommandContext, 'target'>): Gesture {
  const computer = ctx.target?.use === 'computer'
  let combo: KeyCombo
  try {
    combo = parseKeyCombo(said)
  } catch (error) {
    if (computer) throw error
    throw new Error(PHONE_KEYS)
  }
  const mods = comboMods(combo)
  if (instance.keyCombos) {
    return { method: 'input.key', params: { name: combo.name, ...(mods ? { mods, ask: MENU_ASK } : {}) } }
  }
  if (mods === null && BASIC_KEYS.has(combo.name)) return { method: 'input.key', params: { name: combo.name } }
  const chord = combo.mods.length === 1 && (combo.mods[0] === 'cmd' || combo.mods[0] === 'ctrl') && /^[a-z0-9]$/.test(combo.name)
  if (computer && chord) return { method: 'input.key', params: { name: combo.name, mods: 'cmd' } }
  throw new Error(
    computer
      ? `This screen takes Enter, Backspace, Tab, Escape, Space, the arrows, and ctrl+ with a letter or digit — not '${said}'`
      : PHONE_KEYS
  )
}

const PHONE_KEYS = 'key takes Enter, Backspace, Tab, Escape, Space or ArrowUp/Down/Left/Right'

/** The controls part of a snapshot. A screen that cannot list them right now still gets its screenshot, with the reason. */
async function elementsText(instance: BrowserInstance, ctx: UseCommandContext): Promise<string> {
  try {
    const tree = await (instance.elements?.() ?? Promise.reject(new Error('no element list')))
    const lines = [tree.header, ...tree.lines]
    if (tree.lines.length === 0) lines.push('(no controls listed: the app shows accessibility nothing here — use tap X Y)')
    if (tree.more > 0) lines.push(`(${tree.more} more not shown: make a card of one window, or narrow it with ?roi=x,y,w,h)`)
    if (tree.truncated) lines.push('(the app has more elements than were read)')
    lines.push(`Refs hold until the next snapshot: click|menu "${ctx.cardName}" e1, fill "${ctx.cardName}" e1 TEXT, action "${ctx.cardName}" e1 Increment.`)
    return lines.join('\n')
  } catch (error) {
    return `elements: not listed — ${error instanceof Error ? error.message : String(error)}`
  }
}

/**
 * `cookrew browser sources`: what on this machine's screen a card can be made of,
 * as the addresses `browser create` takes. The picker's own list
 * (use-source-service.ts), so the same served gate and Stop stand in front of it;
 * the pictures stay behind, an agent takes a screenshot of the card it makes.
 */
export function sourcesText(list: UseSourceList, others: readonly { readonly id: string; readonly name: string }[] = []): string {
  const there = others.length === 0 ? [] : ['Other computers of the account (a card of one is for a person: it opens that computer and its screen in the app; hand it over with handoff):', ...others.map((m) => `  screen://main?machine=${m.id.toLowerCase()} ${m.name}`)]
  if (list.state !== 'ready') return [`No sources: ${list.message ?? 'this machine cannot share its screen right now'}`, ...there].join('\n')
  const row = (source: UseSource): string =>
    `  ${source.address.padEnd(36)} ${source.title}${source.app && !source.title.startsWith(source.app) ? ` (${source.app})` : ''} — ${source.width}x${source.height}`
  const lines = ['Screens:', ...list.screens.map(row)]
  lines.push('Windows (front to back):', ...(list.windows.length > 0 ? list.windows.map(row) : [`  ${list.windowsNote ?? 'none on screen'}`]), ...there)
  lines.push('Make a card of one: cookrew browser create <address> ["Name"]; a window card shows that window even when covered.')
  return lines.join('\n')
}

/**
 * The file a screenshot goes to: ALWAYS inside the shots folder. Main writes
 * it, outside any sandbox, so a path from the caller would be a write
 * anywhere the owner can write — a name is all a caller chooses.
 */
export function shotName(requested: string | undefined, ctx: Pick<UseCommandContext, 'cardName' | 'now'>): string {
  if (requested === undefined || requested === '') return `${slug(ctx.cardName)}-${ctx.now()}.jpg`
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(requested) || requested.includes('..')) {
    throw new Error('screenshot takes a plain file name (letters, digits, . _ -); it is saved in the shots folder and the path is printed')
  }
  return /\.jpe?g$/i.test(requested) ? requested : `${requested}.jpg`
}

const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'card'

export const SERVED_USE_REFUSED =
  `A served session cannot use ${machineCopy('this Mac', process.platform)}'s screens, cameras or phones — those belong to the owner, not to a caller`

/**
 * THE SERVED-SESSION GATE FOR USES (required, like the secrets gate).
 *
 * A served pane runs a CALLER's work under Seatbelt; the uses run in main,
 * outside it, with the owner's own grants — Screen Recording, the camera,
 * the attached phone, and with the machine switch on, the keyboard. So a
 * served caller may not create or navigate a card to a use address, nor
 * touch a card any of whose tabs is one (a tab switch would make it one).
 * `cardUrls` answers a card's tab addresses by name, or [] for no card.
 * `sources` is the picker (use-source-service.ts): the list of what is on the
 * owner's screen is refused outright, whatever it is asked with.
 */
export function servedUseRefusal(args: readonly string[], cardUrls: (name: string) => readonly string[]): string | null {
  const [sub, first, second] = args
  if (sub === 'sources') return SERVED_USE_REFUSED
  const addresses = sub === 'create' ? [first] : sub === 'navigate' || sub === 'tab-new' ? [second] : []
  const card = sub === 'create' ? second : first
  const all = [...addresses, ...(card ? cardUrls(card) : [])]
  return all.some((url) => typeof url === 'string' && parseUseUrl(url) !== null) ? SERVED_USE_REFUSED : null
}

