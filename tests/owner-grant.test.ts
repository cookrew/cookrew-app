// The owner's grant surface: who may call what, decided by the owner alone.
//
// "Owner-only IPC" is worth nothing if a page the app merely RENDERS can reach
// the same channel. The app hosts browser cards, an install page, and presets
// that ship URLs — none of which the owner authored. So the sender identity is
// checked, not assumed from the fact that IPC is not HTTP.

import { describe, expect, it } from 'vitest'
import { isOwnerPage, isOwnerSender } from '../src/main/owner-grant'

const OWNER = { id: 'owner-webcontents' }
const TOP = { parent: null }

describe('isOwnerPage — the window can be navigated, and its preload goes with it', () => {
  it('the app\'s own page, in a dev server or on disk', () => {
    expect(isOwnerPage('http://localhost:5173/', 'http://localhost:5173')).toBe(true)
    expect(isOwnerPage('http://localhost:5173/?a=1#x', 'http://localhost:5173')).toBe(true)
    expect(isOwnerPage('file:///App/out/renderer/index.html#/x', 'file:///App/out/renderer/index.html')).toBe(true)
  })

  it('anything else is not, however it is dressed', () => {
    expect(isOwnerPage('https://evil.test/', 'http://localhost:5173')).toBe(false)
    expect(isOwnerPage('http://localhost:5174/', 'http://localhost:5173')).toBe(false)
    expect(isOwnerPage('file:///tmp/evil.html', 'file:///App/out/renderer/index.html')).toBe(false)
    expect(isOwnerPage('not a url', 'http://localhost:5173')).toBe(false)
    expect(isOwnerPage('http://localhost:5173/', null)).toBe(false)
    expect(isOwnerPage(undefined, 'http://localhost:5173')).toBe(false)
    // Both of these have the origin 'null', and so does file:.
    expect(isOwnerPage('data:text/html,hi', 'file:///App/out/renderer/index.html')).toBe(false)
    expect(isOwnerPage('about:blank', 'file:///App/out/renderer/index.html')).toBe(false)
  })
})

describe('isOwnerSender — a rendered page is not the owner', () => {
  it('accepts the owner window top frame', () => {
    expect(isOwnerSender(OWNER, TOP, OWNER)).toBe(true)
  })

  it('REFUSES a different webContents — a browser card is not the owner', () => {
    // The hole this exists to close. A browser card hosts whatever page the
    // owner browsed to; reaching the grant from there would let a visited site
    // export the owner's agents to the internet.
    expect(isOwnerSender({ id: 'browser-card' }, TOP, OWNER)).toBe(false)
  })

  it('REFUSES an iframe inside the owner window', () => {
    // An install page rendered in a sub-frame of the owner's own window is
    // still not the owner. Same webContents, different authorship.
    expect(isOwnerSender(OWNER, { parent: { id: 'top' } }, OWNER)).toBe(false)
  })

  it('REFUSES a sender it cannot identify', () => {
    // An unidentifiable sender on the surface that decides who reaches the
    // internet is not a tie to break generously.
    expect(isOwnerSender(OWNER, null, OWNER)).toBe(false)
    expect(isOwnerSender(OWNER, undefined, OWNER)).toBe(false)
  })

  it('REFUSES everything before the owner window exists', () => {
    // Boot order must not be a window in which anything is the owner.
    expect(isOwnerSender(OWNER, TOP, null)).toBe(false)
    expect(isOwnerSender(OWNER, TOP, undefined)).toBe(false)
  })
})

