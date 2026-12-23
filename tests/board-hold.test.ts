import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { navigationEndsHold, type HoldSender } from '../src/main/board-hold'

/**
 * The desktop panel's hold on the probe (src/main/board-hold.ts): refcounted
 * per sender, pushed on change, and released on the last unsubscribe, the
 * page going (a main-frame navigation — not an iframe card's, not
 * history.replaceState), a renderer crash, or the webContents' end.
 */
function sender(id: number) {
  const events = new EventEmitter()
  const sent: string[] = []
  let destroyed = false
  const s = {
    id,
    isDestroyed: () => destroyed,
    send: (channel: string) => void sent.push(channel),
    on: (event: string, listener: (...args: unknown[]) => void) => events.on(event, listener),
    removeListener: (event: string, listener: (...args: unknown[]) => void) => events.removeListener(event, listener)
  } as HoldSender
  return {
    sender: s,
    sent,
    emit: (event: string, ...args: unknown[]) => events.emit(event, ...args),
    listeners: () => events.eventNames().reduce((n, e) => n + events.listenerCount(e), 0),
    destroy: () => {
      destroyed = true
      events.emit('destroyed')
    }
  }
}

describe('navigationEndsHold', () => {
  it('ends the hold only for a main-frame navigation that replaces the document', () => {
    expect(navigationEndsHold({ isMainFrame: true, isSameDocument: false })).toBe(true)
    expect(navigationEndsHold({ isMainFrame: false, isSameDocument: false })).toBe(false) // a legacy iframe card
    expect(navigationEndsHold({ isMainFrame: true, isSameDocument: true })).toBe(false) // history.replaceState
    expect(navigationEndsHold(undefined)).toBe(true) // the positional form: safe side
  })
})

