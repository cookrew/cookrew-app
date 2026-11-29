// THE SYSTEM SETTINGS GUIDE (owner, 2026-11-29: "like UU Remote, drag the app
// straight into System Settings"): the exact page, Cookrew beside it to drag
// in where the list takes an app, and words for what to switch.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { GUIDE, GUIDE_SIZE, guideHtml, guidePlace, isGuidePane } from '../src/main/settings-guide'
import { readNotifyGuided, writeNotifyGuided } from '../src/main/notify-pref'

describe('the pages', () => {
  it('each opens its own System Settings page; notifications at Cookrew itself', () => {
    expect(GUIDE.notifications.url('dev.cookrew.app')).toBe('x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=dev.cookrew.app')
    expect(GUIDE.screen.url('x')).toContain('Privacy_ScreenCapture')
    expect(GUIDE.accessibility.url('x')).toContain('Privacy_Accessibility')
  })
  it('the Privacy lists take the app dragged in; notifications offer a test instead', () => {
    expect([GUIDE.screen.drag, GUIDE.accessibility.drag, GUIDE.notifications.drag]).toEqual([true, true, false])
    expect(GUIDE.notifications.test).toBe(true)
  })
  it('only the three panes are panes', () => {
    expect(['notifications', 'screen', 'accessibility'].every(isGuidePane)).toBe(true)
    for (const bad of ['camera', '', null, 1]) expect(isGuidePane(bad)).toBe(false)
  })
})

describe('the panel', () => {
  it('offers the icon to drag where the list takes it, and says what to switch', () => {
    const html = guideHtml('screen', 'data:image/png;base64,AAA')
    expect(html).toContain('draggable="true"')
    expect(html).toContain('Drag Cookrew into the list above')
    expect(html).not.toContain('id="test"')
    const notes = guideHtml('notifications', null)
    expect(notes).not.toContain('draggable="true"')
    expect(notes).toContain('Alert style: Temporary (or Persistent)')
    expect(notes).toContain('id="test"')
  })
  it('runs nothing from anywhere but itself, and an icon cannot break out of its attribute', () => {
    const html = guideHtml('screen', 'data:x" onerror="alert(1)')
    expect(html).toContain("default-src 'none'")
    expect(html).not.toContain('" onerror="')
  })
  it('stands right of where System Settings opens, inside the screen', () => {
    const work = { x: 0, y: 25, width: 1728, height: 1080 }
    const at = guidePlace(work)
    expect(at.x).toBeGreaterThan(work.width / 2)
    expect(at.x + GUIDE_SIZE.width).toBeLessThanOrEqual(work.width)
    expect(at.y).toBeGreaterThanOrEqual(work.y)
    const small = guidePlace({ x: 0, y: 0, width: 400, height: 300 })
    expect(small.x).toBeGreaterThanOrEqual(0)
  })
})

describe('once per desktop', () => {
  it('remembers that the notifications page was shown', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-guide-'))
    expect(readNotifyGuided(dir)).toBe(false)
    writeNotifyGuided(dir)
    expect(readNotifyGuided(dir)).toBe(true)
  })
})
