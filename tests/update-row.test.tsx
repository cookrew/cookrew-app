// THE UPDATE ROWS in ⋯: a switch, and a way to the download page when there is
// something to download. Where the bridge has no such call the row is not there.
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { UpdateRows, UpdateRowsView } from '../src/renderer/src/UpdateRow'
import type { UpdateInstall, UpdateStatus } from '../src/shared/update-check'

const draw = (on: boolean, version: string | null, install: UpdateInstall = 'page', auto = false, channelState: Partial<UpdateStatus> = {}): string =>
  renderToStaticMarkup(
    <UpdateRowsView
      status={{
        on, auto, install, available: version === null ? null : { version, url: `https://github.com/cookrew/cookrew-app/releases/tag/v${version}` },
        updateChannel: 'stable', previewBuild: false, previewUnavailable: false, reinstall: null, ...channelState
      }}
      onToggle={() => undefined}
      onChannel={() => undefined}
      onCheck={() => undefined}
      onOpen={() => undefined}
      onRestart={() => undefined}
    />
  )

describe('UpdateRows', () => {
  it('sends the user’s channel and manual update actions through the desktop bridge', () => {
    const bridge = {
      setUpdateCheck: vi.fn(async () => undefined), setUpdateChannel: vi.fn(async () => undefined),
      checkUpdateNow: vi.fn(async () => undefined), openExternal: vi.fn(async () => undefined),
      restartToUpdate: vi.fn(async () => undefined)
    }
    vi.stubGlobal('window', { cookrew: bridge })
    try {
      const url = 'https://github.com/cookrew/cookrew-app/releases/tag/v0.7.12'
      const actions = UpdateRows({ status: {
        on: false, auto: true, available: null, install: 'page', updateChannel: 'preview',
        previewBuild: true, previewUnavailable: false, reinstall: null
      } }).props as React.ComponentProps<typeof UpdateRowsView>
      actions.onToggle()
      actions.onChannel('stable')
      actions.onCheck()
      actions.onOpen(url)
      actions.onRestart()
      expect(bridge.setUpdateCheck.mock.calls).toEqual([[true]])
      expect(bridge.setUpdateChannel.mock.calls).toEqual([['stable']])
      expect(bridge.checkUpdateNow).toHaveBeenCalledOnce()
      expect(bridge.openExternal.mock.calls).toEqual([[url]])
      expect(bridge.restartToUpdate).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('UpdateRowsView', () => {
  it('says the switch is on, and what it sends', () => {
    const html = draw(true, null)
    expect(html).toContain('Check for updates on')
    expect(html).toContain('GitHub')
    expect(html).toContain('aria-pressed="true"')
  })

  it('off reads off', () => {
    expect(draw(false, null)).toContain('Check for updates off')
  })

  it('offers the version it found', () => {
    expect(draw(true, '0.5.0')).toContain('Download Cookrew 0.5.0')
  })

  it('offers nothing when nothing was found', () => {
    expect(draw(true, null)).not.toContain('Download')
  })

  it('a build that installs itself calls the switch what it is', () => {
    const html = draw(true, null, 'page', true)
    expect(html).toContain('Automatic updates on')
    expect(html).toContain('downloads it')
  })

  it('shows the download under way, and it cannot be pressed', () => {
    const html = draw(true, '0.5.0', 'downloading', true)
    expect(html).toContain('Downloading Cookrew 0.5.0')
    expect(html).toContain('disabled')
  })

  it('puts the stable and preview choices beside automatic updates', () => {
    const html = draw(true, null, 'page', true)
    expect(html).toMatch(/Automatic updates on.*Update channel.*aria-pressed="true">Stable.*aria-pressed="false">Preview/)
    expect(html).not.toContain('cr-preview-badge')
  })

  it('marks a running preview even after choosing stable and offers a reinstall', () => {
    const html = draw(false, null, 'page', true, {
      updateChannel: 'stable', previewBuild: true,
      reinstall: { version: '0.7.12', url: 'https://github.com/cookrew/cookrew-app/releases/tag/v0.7.12' }
    })
    expect(html).toContain('cr-preview-badge')
    expect(html).toContain('Reinstall stable 0.7.12')
    expect(html).not.toContain('Restart to update')
  })

  it('reports when the selected preview is unavailable and offers a return to stable', () => {
    const html = draw(false, null, 'page', true, { updateChannel: 'preview', previewUnavailable: true })
    expect(html).toContain('Preview updates are unavailable')
    expect(html).toContain('aria-pressed="false">Stable')
  })

  it('offers the restart once it is downloaded', () => {
    const html = draw(true, '0.5.0', 'ready', true)
    expect(html).toContain('Restart to update to 0.5.0')
    expect(html).not.toContain('Download Cookrew')
  })
})
