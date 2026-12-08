import { cookrew } from './api'
import { readHandoffs } from '../../shared/browser-handoff'

/**
 * A WEB CARD ON THE PHONE IS ITS REAL PAGE (owner 12-08: no layout stream, no
 * H.264 for web pages). In the retired phone shell (MyGo's web view app; the native app does this itself, native/native_pages_phone.go) the page
 * opens natively, signed in with that site's cookies from the card's Mac
 * (card-signin.ts), on the phone's own engine, size and network; closed, the
 * site's cookies go back, and a handoff on the card is handed back done. In a
 * plain browser it opens the address: a web page cannot carry cookies to
 * another site.
 */

interface MyGoRuntime {
  call: (method: string, ...args: unknown[]) => Promise<unknown>
  on: (event: string, listener: (value: unknown) => void) => () => void
}

const runtime = (): MyGoRuntime | null => {
  const g = globalThis as { mygo?: MyGoRuntime }
  return g.mygo && typeof g.mygo.call === 'function' ? g.mygo : null
}

/** Whether the console runs in the phone app (it binds Cards). */
let native: Promise<boolean> | null = null
export function inPhoneApp(): Promise<boolean> {
  native ??= (runtime()?.call('Cards.IsNative').then((yes) => yes === true, () => false) ?? Promise.resolve(false))
  return native
}

/** A web page (http or https), not a screen, a phone or a camera. */
export function isWebPage(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

/** A page the phone app serves on the phone's 127.0.0.1:<port> (the retired shell; native/phone_loopback.go now) asks its Mac through here. */
async function loopback(port: unknown, request: unknown): Promise<{ status: number; headers: [string, string][]; body: string }> {
  try {
    const fetch = cookrew().loopbackFetch
    if (!fetch || typeof port !== 'number') throw new Error('This Mac cannot serve its loopback pages to the phone yet.')
    return await fetch(port, request as Parameters<typeof fetch>[1])
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error)
    return { status: 502, headers: [['content-type', 'text/plain; charset=utf-8']], body: btoa(unescape(encodeURIComponent(`Cookrew could not reach this page on its Mac: ${said}`))) }
  }
}

let listening = false
/** Once: a page the phone app closed hands its site's cookies back, and its handoff back done. */
function listen(mygo: MyGoRuntime): void {
  if (listening) return
  listening = true
  ;(globalThis as { __cookrewLoopback?: typeof loopback }).__cookrewLoopback = loopback
  mygo.on('cookrew-card-closed', (value) => {
    const closed = value as { cardId?: unknown; cookies?: unknown }
    if (typeof closed?.cardId !== 'string') return
    const cardId = closed.cardId
    const api = cookrew()
    const cookies = Array.isArray(closed.cookies) ? closed.cookies : []
    void (api.saveCardSignin?.(cardId, cookies) ?? Promise.resolve(null))
      .catch(() => null)
      .then(() => api.browserHandoffs?.())
      .then((list) => {
        if (readHandoffs(list ?? []).some((h) => h.cardId === cardId)) return api.handBack?.(cardId, 'done')
      })
      .catch(() => {})
  })
}

/** Open the card's real page: natively signed in in the phone app, else in a new tab. Never throws. */
export async function openRealPage(cardId: string, url: string): Promise<'native' | 'tab' | 'failed'> {
  const mygo = runtime()
  if (mygo && (await inPhoneApp())) {
    listen(mygo)
    try {
      const signin = await cookrew().cardSignin?.(cardId)
      await mygo.call('Cards.Open', cardId, signin?.url ?? url, signin?.cookies ?? [])
      return 'native'
    } catch {
      // The Mac answered nothing (an older build, or the plain relay line): the page, unsigned.
      try {
        await mygo.call('Cards.Open', cardId, url, [])
        return 'native'
      } catch {
        return 'failed'
      }
    }
  }
  return window.open(url, '_blank', 'noopener') ? 'tab' : 'failed'
}
