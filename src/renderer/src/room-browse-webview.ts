import { memberAddress, parseMemberBrowse, type MemberBrowse, type MemberKey } from '../../shared/room-cards'

/**
 * A ROOM MEMBER'S ACTION ON A PAGE THIS WINDOW DRAWS (prod QA 0.7.9): on a
 * machine with no headless Chrome — every Cookrew Cloud sandbox — a browser
 * card is a <webview> here, and main hands a member's action (checked there:
 * the member may operate the card, the address is a plain public page) to the
 * browser engine, which finds the card's webview by id and runs it here.
 *
 * Only the webview's own methods: an address loaded, input events sent, text
 * inserted, the page scrolled by a number. Nothing the member typed is ever
 * made into a script, and the action is read whole again, the address asked
 * again, before the webview is touched.
 */

/** What of a <webview> this needs (Electron's WebviewTag). */
export interface MemberWebview {
  readonly clientWidth: number
  readonly clientHeight: number
  loadURL(url: string): Promise<void>
  sendInputEvent(event: WebviewInputEvent): void
  insertText(text: string): Promise<void>
  executeJavaScript(code: string): Promise<unknown>
}

export type WebviewInputEvent =
  | { readonly type: 'mouseMove'; readonly x: number; readonly y: number }
  | { readonly type: 'mouseDown' | 'mouseUp'; readonly x: number; readonly y: number; readonly button: 'left'; readonly clickCount: 1 }
  | { readonly type: 'keyDown' | 'keyUp' | 'char'; readonly keyCode: string }

export type WebviewStep =
  | { readonly kind: 'load'; readonly url: string }
  | { readonly kind: 'input'; readonly event: WebviewInputEvent }
  | { readonly kind: 'insert'; readonly text: string }
  | { readonly kind: 'scroll'; readonly dy: number }

/** A member's key as Electron names it in an input event. */
const KEY_CODES: Record<MemberKey, string> = {
  Enter: 'Enter',
  Backspace: 'Backspace',
  Tab: 'Tab',
  Escape: 'Escape',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right'
}

/** The steps an action is on a page of this size (CSS px); null for an address outside the room. */
export function memberWebviewSteps(action: MemberBrowse, size: { readonly width: number; readonly height: number }): WebviewStep[] | null {
  switch (action.kind) {
    case 'navigate':
      return memberAddress(action.url) === null ? [{ kind: 'load', url: action.url }] : null
    case 'click': {
      const x = Math.round(action.x * size.width)
      const y = Math.round(action.y * size.height)
      return [
        { kind: 'input', event: { type: 'mouseMove', x, y } },
        { kind: 'input', event: { type: 'mouseDown', x, y, button: 'left', clickCount: 1 } },
        { kind: 'input', event: { type: 'mouseUp', x, y, button: 'left', clickCount: 1 } }
      ]
    }
    case 'type':
      return [{ kind: 'insert', text: action.text }]
    case 'key': {
      const keyCode = KEY_CODES[action.key]
      // Enter is a character too: without it a form's submit never hears the key.
      const char: WebviewStep[] = action.key === 'Enter' ? [{ kind: 'input', event: { type: 'char', keyCode: '\r' } }] : []
      return [{ kind: 'input', event: { type: 'keyDown', keyCode } }, ...char, { kind: 'input', event: { type: 'keyUp', keyCode } }]
    }
    case 'scroll':
      return [{ kind: 'scroll', dy: action.dy }]
  }
}

/**
 * A load the card itself took over is a load done: the canvas follows the page and sets the
 * webview's src to where it went, which aborts the promise of the load that got it there
 * (Electron's ERR_ABORTED, -3, said in the words when it crosses IPC). Any other failure stands.
 */
const takenOver = (error: unknown): void => {
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'ERR_ABORTED' || (error instanceof Error && /\bERR_ABORTED \(-3\)/.test(error.message))) return
  throw error
}

/** Run one action, read whole again, on the card's webview. */
export async function runMemberWebview(webview: MemberWebview, raw: unknown): Promise<'done' | 'bad_action' | 'bad_address'> {
  const action = parseMemberBrowse(raw)
  if (action === null) return 'bad_action'
  const steps = memberWebviewSteps(action, { width: webview.clientWidth, height: webview.clientHeight })
  if (steps === null) return 'bad_address'
  for (const step of steps) {
    if (step.kind === 'load') await webview.loadURL(step.url).catch(takenOver)
    else if (step.kind === 'input') webview.sendInputEvent(step.event)
    else if (step.kind === 'insert') await webview.insertText(step.text)
    // A finite number, checked by parseMemberBrowse: the only value that reaches the page's script.
    else await webview.executeJavaScript(`scrollBy(0, ${Number(step.dy)})`)
  }
  return 'done'
}
