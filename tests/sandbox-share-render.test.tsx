import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { WorkspaceWall } from '../src/renderer/src/WorkspaceWall'
import { ChangesBody } from '../src/renderer/src/sandbox-share/SandboxChangesPanel'
import { SandboxShareSheet } from '../src/renderer/src/sandbox-share/SandboxShareSheet'
import { refusalOf, sandboxDevicesOf, shareApiOf, type ShareApi } from '../src/renderer/src/sandbox-share/share-client'
import type { AccountMachine } from '../src/shared/zoom-fleet'
import type { CookrewApi } from '../src/renderer/src/api'

/**
 * SHARE INTO SANDBOX, ON THE WALL: the action is there only where the bridge
 * can share; the account's sandbox devices are the ones listed; the diff from a
 * sandbox is drawn as text, never as markup.
 */

const machine = (over: Partial<AccountMachine>): AccountMachine => ({
  id: '0f8c7b1e-1234-4abc-9def-0123456789ab',
  name: 'Mac',
  online: true,
  lastSeenAt: null,
  appVersion: null,
  profile: null,
  workspaces: [],
  current: false,
  ...over
})

const api = (): ShareApi => ({
  shareStart: vi.fn(async () => ({ ok: false as const, why: 'no' })),
  shareList: vi.fn(async () => []),
  sharePatch: vi.fn(async () => ({ ok: false as const, why: 'no' })),
  shareApply: vi.fn(async () => ({ ok: false as const, why: 'no' })),
  zoomFleetMachines: vi.fn(async () => ({ ok: true as const, machines: [] }))
})

describe('the share client', () => {
  it('lists the account’s sandbox devices, never this machine, by name', () => {
    const list = sandboxDevicesOf([
      machine({ id: 'a', name: 'Studio', sandbox: undefined }),
      machine({ id: 'b', name: 'Sandbox Two', sandbox: { by: 'a', at: 1 }, online: false }),
      machine({ id: 'c', name: 'Sandbox One', sandbox: { by: 'a', at: 2 } }),
      machine({ id: 'd', name: 'Me', sandbox: { by: 'a', at: 3 }, current: true })
    ])
    expect(list).toEqual([
      { id: 'c', name: 'Sandbox One', online: true },
      { id: 'b', name: 'Sandbox Two', online: false }
    ])
  })

  it('is there only on a bridge that has every share call', () => {
    expect(shareApiOf(null)).toBeNull()
    expect(shareApiOf({ shareStart: async () => ({ ok: false, why: '' }) } as unknown as CookrewApi)).toBeNull()
    const full = api()
    expect(shareApiOf(full as unknown as CookrewApi)).toBe(full)
    expect(refusalOf({ ok: false, why: 'Because.' })).toBe('Because.')
    expect(refusalOf({ ok: false, reason: 'not_owner' })).toMatch(/did not work/)
  })
})

describe('the wall offers it', () => {
  const WS = [{ id: 'w1', name: 'App', icon: '📁', dir: '~/app' }, { id: 'w2', name: 'Lab', icon: '🧪', dir: '~/lab' }]
  const wall = (shareApi: ShareApi | null): string =>
    renderToStaticMarkup(
      <WorkspaceWall open workspaces={WS} activeId="w1" recent={['w1', 'w2']} shots={{}} stage={{ left: 0, top: 0, width: 1200, height: 800 }} now={1} onEnter={() => undefined} onClose={() => undefined} onCreate={() => undefined} onDirectories={() => undefined} onRemove={() => undefined} shareApi={shareApi} />
    )

  it('a SANDBOX… action on a workspace, only where the bridge can share', () => {
    expect(wall(api())).toContain('SANDBOX…')
    expect(wall(null)).not.toContain('SANDBOX…')
  })

  it('the sheet names the workspace and looks for devices', () => {
    const html = renderToStaticMarkup(<SandboxShareSheet api={api()} workspace={{ id: 'w1', name: 'My App' }} onClose={() => undefined} />)
    expect(html).toContain('&quot;MY APP&quot; IN A SANDBOX')
    expect(html).toContain('Looking for sandbox devices')
    expect(html).toContain('.env stays here')
  })
})

describe('the review', () => {
  it('draws the diff and file names as text: markup in them is escaped', () => {
    const html = renderToStaticMarkup(
      <ChangesBody
        review={{
          reviewId: 'r1',
          files: [{ path: '<img src=x onerror=alert(1)>.md', adds: 2, dels: 1 }, { path: 'logo.png', adds: null, dels: null }],
          text: 'diff --git a/x b/x\n+<script>alert(1)</script>\n',
          cut: true,
          baseChanged: true
        }}
      />
    )
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;.md')
    expect(html).toContain('+2')
    expect(html).toContain('−1')
    expect(html).toContain('bin')
    expect(html).toMatch(/cut short/)
    expect(html).toMatch(/changed since the share/)
  })
})
