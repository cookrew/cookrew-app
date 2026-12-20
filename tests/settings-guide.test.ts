// THE SYSTEM SETTINGS GUIDE (owner, 2026-11-29): the exact page for each switch
// macOS keeps from the app.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { openSettingsPage, SETTINGS_PAGE } from '../src/main/settings-guide'
import { readNotifyGuided, writeNotifyGuided } from '../src/main/notify-pref'

describe('the pages', () => {
  it('each opens its own System Settings page; notifications at Cookrew itself', () => {
    expect(SETTINGS_PAGE.notifications('dev.cookrew.app')).toBe('x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=dev.cookrew.app')
    expect(SETTINGS_PAGE.screen('x')).toContain('Privacy_ScreenCapture')
    expect(SETTINGS_PAGE.accessibility('x')).toContain('Privacy_Accessibility')
  })

  it('opens the page for the app, and a failure to open stays a log line', async () => {
    const opened: string[] = []
    await openSettingsPage('notifications', async (url) => void opened.push(url))
    expect(opened).toEqual(['x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=dev.cookrew.app'])
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(openSettingsPage('screen', async () => Promise.reject(new Error('no')))).resolves.toBeUndefined()
    expect(log).toHaveBeenCalled()
    log.mockRestore()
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
