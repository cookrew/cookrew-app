/**
 * AN AGENT'S HAND IN THE DESKTOP'S OWN WEB VIEW OF A CARD (owner 12-07, option A
 * step 2: 「按下一步计划进行」, and the engine asked of the owner: "Desktop web
 * view"). While the desktop app holds a card in its system web view
 * (native/native_pages_desktop.go), agents act THERE: the owner watches that
 * page, and a click or a fill done in the card's Chrome would never show in it.
 * One engine per card at a time, so a form is never submitted twice. While no
 * desktop holds the card, its Chrome is the engine, as before.
 *
 *   browser:native-held    app → daemon  the cards whose web view is loaded now,
 *                                        [{card, url}]: the whole list, said
 *                                        again every few seconds (a hold not
 *                                        said again expires). A view kept off
 *                                        screen may still be on an address the
 *                                        card has left (its Chrome navigated):
 *                                        it holds the card only at that url.
 *   browser:native-run     daemon → app  {id, card, op}: eval an expression, a
 *                                        trusted click at a viewport point, or
 *                                        a capture of what the view shows
 *   browser:native-result  app → daemon  {id, ok, value | error}
 *
 * Owner only (index.ts wraps both handles in ownerOnly, and the run goes to the
 * owner's window alone): what runs is the agent's page script.
 *
 * Not here yet: keystrokes are still the page script's (as in Chrome, where
 * only click is a trusted event); navigation and tabs stay the card's (its
 * Chrome navigates, the web view follows the card's address).
 */

import { randomUUID } from 'node:crypto'

export const NATIVE_HELD_TTL_MS = 8_000
export const NATIVE_RUN_TIMEOUT_MS = 15_000
export const NATIVE_HELD_MAX = 64

export type NativeOp =
  | { readonly op: 'eval'; readonly expr: string }
  | { readonly op: 'click'; readonly x: number; readonly y: number }
  | { readonly op: 'capture' }
  | { readonly op: 'preview' }

export type NativeRunRequest = NativeOp & { readonly id: string; readonly card: string }

/** What a card's web view answers an agent: the same calls the command engine makes of a Chrome page. */
export interface NativePageDriver {
  evaluate(expression: string): Promise<unknown>
  /** A trusted click at viewport points; rejects with NativeClickUnplaced when the view is not on screen. */
  clickAt(x: number, y: number): Promise<void>
  pageInfo(): Promise<{ url: string; title: string; viewport: string }>
  /** What the web view shows, as base64 JPEG, and its viewport in points. */
  capture(): Promise<{ jpeg: string; width: number; height: number }>
  preview(): Promise<string | null>
}

/** The view is loaded but not laid out on screen: no point to press, so the page script clicks instead. */
export class NativeClickUnplaced extends Error {
  constructor() {
    super('the web view is not on screen')
  }
}

export const UNPLACED = 'unplaced'

interface Pending {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

export interface NativePagesDeps {
  /** The run, to the owner's desktop app (index.ts · mainWindow). */
  readonly send: (request: NativeRunRequest) => void
  readonly now?: () => number
  readonly timeoutMs?: number
  readonly newId?: () => string
}

const isString = (v: unknown): v is string => typeof v === 'string'

export class NativePages {
  /** card → the address its web view is on, and until when that is believed. */
  private held = new Map<string, { readonly url: string; readonly until: number }>()
  private readonly pending = new Map<string, Pending>()

  constructor(private readonly deps: NativePagesDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  /** browser:native-held: the cards the desktop holds now, replacing what it said before. */
  hold(holds: unknown): boolean {
    if (!Array.isArray(holds) || holds.length > NATIVE_HELD_MAX) return false
    const entries = holds as { card?: unknown; url?: unknown }[]
    if (!entries.every((h) => h !== null && typeof h === 'object' && isString(h.card) && isString(h.url))) return false
    const until = this.now() + NATIVE_HELD_TTL_MS
    this.held = new Map(entries.map((h) => [h.card as string, { url: h.url as string, until }]))
    return true
  }

  /** Whether the desktop's web view holds the card, on the card's address url now. */
  isHeld(card: string, url: string): boolean {
    const hold = this.held.get(card)
    return hold !== undefined && hold.until > this.now() && hold.url === url
  }

  /** The card's web view as an engine, while the desktop holds it at url; null: its Chrome is the engine. */
  driverFor(card: string, url: string): NativePageDriver | null {
    if (!this.isHeld(card, url)) return null
    const run = (op: NativeOp): Promise<unknown> => this.run(card, op)
    return {
      evaluate: (expr) => run({ op: 'eval', expr }),
      clickAt: async (x, y) => {
        const answer = await run({ op: 'click', x, y })
        if (answer === UNPLACED) throw new NativeClickUnplaced()
      },
      pageInfo: async () => {
        const info = (await run({ op: 'eval', expr: PAGE_INFO })) as { url?: unknown; title?: unknown; w?: unknown; h?: unknown } | null
        return {
          url: isString(info?.url) ? info.url : '',
          title: isString(info?.title) ? info.title : '',
          viewport: `${Number(info?.w) || 0}x${Number(info?.h) || 0}`
        }
      },
      capture: async () => {
        const shot = (await run({ op: 'capture' })) as { jpeg?: unknown; w?: unknown; h?: unknown } | null
        if (!isString(shot?.jpeg) || shot.jpeg === '') throw new Error('the web view gave no picture yet; try again in a moment')
        return { jpeg: shot.jpeg, width: Number(shot.w) || 0, height: Number(shot.h) || 0 }
      },
      preview: async () => {
        const jpeg = await run({ op: 'preview' })
        return isString(jpeg) ? jpeg : null
      }
    }
  }

  /** browser:native-result: the app's answer to one run. */
  answer(raw: unknown): boolean {
    const a = raw as { id?: unknown; ok?: unknown; value?: unknown; error?: unknown } | null
    if (!a || !isString(a.id)) return false
    const waiting = this.pending.get(a.id)
    if (!waiting) return false
    this.pending.delete(a.id)
    clearTimeout(waiting.timer)
    if (a.ok === true) waiting.resolve(a.value ?? null)
    else waiting.reject(new Error(isString(a.error) && a.error ? `in the desktop's web view: ${a.error}` : "the desktop's web view could not do it"))
    return true
  }

  private run(card: string, op: NativeOp): Promise<unknown> {
    const id = (this.deps.newId ?? randomUUID)()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error("the desktop's web view did not answer in time"))
      }, this.deps.timeoutMs ?? NATIVE_RUN_TIMEOUT_MS)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.deps.send({ ...op, id, card })
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }
}

const PAGE_INFO = '({ url: location.href, title: document.title, w: innerWidth, h: innerHeight })'
