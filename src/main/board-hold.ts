/**
 * The desktop board panel's hold on the probe.
 *
 * A renderer that opens the board says so over IPC (board:subscribe), gets
 * the board pushed on every change (board:update, coalesced), and releases
 * with board:unsubscribe — or without saying anything, because a reload
 * destroys the JS context and not the webContents, so the preload's
 * release never runs. The hold therefore also goes with the navigation
 * that reloads the page, a renderer crash, and the webContents' end.
 *
 * Refcounted per sender so two panels in one window share one hold.
 * Extracted from index.ts so every one of those releases has a unit.
 */
import type { BoardSnapshot } from './board-index'

/** The slice of Electron's WebContents the hold needs — fakeable. */
export interface HoldSender {
  readonly id: number
  isDestroyed(): boolean
  send(channel: string, payload: BoardSnapshot): void
  on(event: string, listener: (...args: unknown[]) => void): unknown
  removeListener(event: string, listener: (...args: unknown[]) => void): unknown
}

/** What did-start-navigation says about itself, in the details form. */
export interface NavigationDetails {
  isMainFrame?: boolean
  isSameDocument?: boolean
}

/**
 * Only a navigation that REPLACES THE PAGE ends the hold: a sub-frame
 * (a legacy iframe card) navigating, or history.replaceState (the auth
 * gate), leaves the renderer — and its panel — exactly where they were.
 * A form without the fields (older positional args) is taken as the page
 * going, which is the safe side: a released hold costs one re-subscribe.
 */
export function navigationEndsHold(details: NavigationDetails | undefined): boolean {
  if (!details) return true
  return details.isMainFrame !== false && details.isSameDocument !== true
}

