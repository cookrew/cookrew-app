/**
 * WHOSE ADDRESS A CARD KEEPS. A card on the desktop has two browsers: the web
 * view the person uses and the card's Chrome, which is sent wherever the view
 * goes. Chrome's own address used to become the card's every time, and a site
 * that does not know Chrome (a sign-in made in the view, bound to it) sent
 * Chrome to its sign-in page: the card's address followed, and the signed-in
 * view with it (owner 2026-12-23: Cloudflare, redirecting, then blank).
 *
 * While the desktop has a web view of the card, where Chrome goes of its own
 * accord (a redirect, a page's script) stays Chrome's. What someone does in
 * Chrome (a click, a key, an address given to it) still moves the card.
 */

import type { BrowserNodeData } from '../shared/model'
import { activeBrowserTab, browserTabs } from '../shared/model'
import type { HeadlessPageState } from './headless-chrome'

/** The card's change for what its Chrome shows now; 'same' when there is none, 'left' when it stays Chrome's own. */
export function pageStatePatch(
  node: BrowserNodeData,
  tabId: string,
  state: HeadlessPageState,
  viewLoaded: boolean
): Partial<BrowserNodeData> | 'same' | 'left' {
  const tabs = browserTabs(node)
  const tab = tabs.find((candidate) => candidate.id === tabId)
  if (!tab) return 'same'
  const active = activeBrowserTab(node).id === tabId
  // Once it strayed it stays so, the view closed or not: the card's address is where the person was.
  if (active && state.own === true && (viewLoaded || state.strayed === true)) return 'left'
  if (tab.url === state.url && tab.title === state.title) return 'same'
  return {
    tabs: tabs.map((candidate) => (candidate.id === tabId ? { ...candidate, url: state.url, title: state.title } : candidate)),
    ...(active ? { url: state.url } : {})
  }
}
