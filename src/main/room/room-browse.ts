import { sanitizeInput, type CdpInputCommand } from '../../shared/cast-input'
import type { BrowserNodeData } from '../../shared/model'
import { memberAddress, type MemberBrowse } from '../../shared/room-cards'
import { mainDrawsCard } from '../browser-owner'

/**
 * A MEMBER'S ACTION ON A PAGE (room-cards.ts · browse), once the door has said
 * this member may operate this card. Nothing a member sends reaches Chrome as
 * it was sent: a press, a key, typing or a scroll becomes the same few input
 * commands the live viewer's whitelist makes (shared/cast-input.ts ·
 * sanitizeInput), and an address is opened only when it is a plain public web
 * page (memberAddress), asked here again whatever the door asked. No script,
 * no evaluate, no file.
 */

export interface BrowsePage {
  /** The page's CSS viewport, where a press on the picture lands. */
  readonly viewport: { readonly width: number; readonly height: number }
  dispatchInput(method: CdpInputCommand['method'], params: CdpInputCommand['params']): Promise<void> | void
  navigate(url: string): Promise<void>
}

export type BrowseOutcome = 'done' | 'bad_action' | 'bad_address'

/** The viewer's input message for an action that is input; null for navigate. */
function inputOf(action: Exclude<MemberBrowse, { kind: 'navigate' }>, width: number, height: number): Record<string, unknown> {
  switch (action.kind) {
    case 'click':
      return { t: 'tap', x: action.x * width, y: action.y * height }
    case 'type':
      return { t: 'text', text: action.text }
    case 'key':
      return { t: 'key', key: action.key }
    case 'scroll':
      return { t: 'wheel', x: width / 2, y: height / 2, dy: action.dy }
  }
}

export interface MemberBrowserDeps {
  /** Does a headless Chrome own this machine's pages (index.ts · interactiveBrowserEnabled)? */
  readonly pagesHeadless: () => boolean
  /** The card's headless page, started if cold; null when it has none here. */
  readonly headless: (card: BrowserNodeData) => Promise<BrowsePage | null>
  /**
   * The action, already checked, on the card's <webview> in this machine's window
   * (renderer/room-browse-webview.ts, through the browser engine); rejects when that
   * webview is not there.
   */
  readonly renderer: (cardId: string, action: MemberBrowse) => Promise<unknown>
}

/**
 * WHERE A MEMBER'S ACTION GOES (prod QA 0.7.9): the page main draws (a headless
 * Chrome's, or a use card's device), or else the card's webview in the window,
 * which is where every Cookrew Cloud sandbox draws its pages: its template has
 * no Chrome, so before this every action there was `browser_unavailable`. The
 * address is asked here first, whichever way it then goes.
 */
export function memberBrowser(deps: MemberBrowserDeps): (card: BrowserNodeData, action: MemberBrowse) => Promise<BrowseOutcome | 'unavailable'> {
  return async (card, action) => {
    if (action.kind === 'navigate' && memberAddress(action.url) !== null) return 'bad_address'
    if (!mainDrawsCard(card, deps.pagesHeadless())) {
      return deps.renderer(card.id, action).then(
        () => 'done' as const,
        () => 'unavailable' as const
      )
    }
    const page = await deps.headless(card).catch(() => null)
    return page === null ? 'unavailable' : runMemberBrowse(page, action)
  }
}

export async function runMemberBrowse(page: BrowsePage, action: MemberBrowse): Promise<BrowseOutcome> {
  if (action.kind === 'navigate') {
    if (memberAddress(action.url) !== null) return 'bad_address'
    await page.navigate(action.url)
    return 'done'
  }
  const width = page.viewport.width > 0 ? page.viewport.width : 1
  const height = page.viewport.height > 0 ? page.viewport.height : 1
  const commands = sanitizeInput(inputOf(action, width, height), { displayScale: 1, viewportWidth: width, viewportHeight: height })
  if (commands === null) return 'bad_action'
  for (const command of commands) await page.dispatchInput(command.method, command.params)
  return 'done'
}
