// MAGPIE'S SETTINGS, BUILT INTO COOKREW (owner 2026-11-29). Magpie's own page
// opens in a sheet of the app, in a webview of its own session that main signs
// in; the key never reaches the renderer, the session takes only the bare
// loopback page, and the page stays on its own address.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { openMagpieSheetSession, type MagpieSheetDeps } from '../src/main/magpie-card-open'
import { SETTINGS_SHEET_PARTITION, magpiePagePort, magpieSheetAttach, outsideLink, staysOnMagpie } from '../src/shared/magpie-sheet'
import { MagpieSheetView, SHEET_COPY } from '../src/renderer/src/routing/MagpieSheet'

const KEY = 'cookrew-0123456789abcdef0123456789abcdef0123456789abcdef'
const PAGE = 'http://127.0.0.1:3433/'

describe('the sheet session takes only Magpie’s page', () => {
  it('reads the port of a bare loopback page, and nothing else', () => {
    expect(magpiePagePort(PAGE)).toBe(3433)
    for (const url of [`${PAGE}?k=${KEY}`, 'http://127.0.0.1:3433/agents', 'http://localhost:3433/', 'https://127.0.0.1:3433/', 'http://127.0.0.1:99999/', 'http://user:pw@127.0.0.1:3433/', 42]) {
      expect(magpiePagePort(url)).toBeNull()
    }
  })

  it('attaches the page in the sheet session only, and refuses anything else there', () => {
    expect(magpieSheetAttach(SETTINGS_SHEET_PARTITION, PAGE)).toBe('magpie')
    expect(magpieSheetAttach(SETTINGS_SHEET_PARTITION, 'https://example.com/')).toBe('refuse')
    expect(magpieSheetAttach(SETTINGS_SHEET_PARTITION, `${PAGE}?k=${KEY}`)).toBe('refuse')
    expect(magpieSheetAttach(SETTINGS_SHEET_PARTITION, undefined)).toBe('refuse')
    expect(magpieSheetAttach('persist:browser-card', 'https://example.com/')).toBe('pass')
    expect(magpieSheetAttach(undefined, PAGE)).toBe('pass')
  })

  it('stays on its own address and port; the web goes to the system browser', () => {
    expect(staysOnMagpie(PAGE, 'http://127.0.0.1:3433/providers?tab=keys')).toBe(true)
    expect(staysOnMagpie(PAGE, 'http://127.0.0.1:8639/')).toBe(false)
    expect(staysOnMagpie(PAGE, 'https://example.com/')).toBe(false)
    expect(staysOnMagpie(PAGE, 'file:///etc/passwd')).toBe(false)
    // Before the first page has loaded: the attached page's own loopback redirect.
    expect(staysOnMagpie('', 'http://127.0.0.1:3433/agents')).toBe(true)
    expect(staysOnMagpie('about:blank', 'https://example.com/')).toBe(false)
    expect(outsideLink('https://docs.example.com/x')).toBe('https://docs.example.com/x')
    expect(outsideLink('file:///etc/passwd')).toBeNull()
    expect(outsideLink('javascript:alert(1)')).toBeNull()
  })
})

function deps(over: Partial<MagpieSheetDeps> = {}): MagpieSheetDeps & { partition: ReturnType<typeof vi.fn>; guard: ReturnType<typeof vi.fn> } {
  const partition = vi.fn(async () => {})
  const guard = vi.fn()
  return {
    switchedOn: () => true,
    open: async () => ({ ok: true, port: 3433, url: PAGE, cookie: { name: 'magpie_web_3433', value: KEY } }),
    setPartitionCookie: partition,
    guardPartition: guard,
    partition,
    guard,
    ...over
  }
}

describe('openMagpieSheetSession', () => {
  it('signs the sheet session in, guarded to the page port, and answers with the bare address only', async () => {
    const d = deps()
    const answer = await openMagpieSheetSession(d)
    expect(answer).toEqual({ ok: true, url: PAGE })
    expect(JSON.stringify(answer)).not.toContain(KEY)
    expect(d.guard).toHaveBeenCalledWith(SETTINGS_SHEET_PARTITION, 3433)
    expect(d.partition).toHaveBeenCalledWith(SETTINGS_SHEET_PARTITION, { url: PAGE, name: 'magpie_web_3433', value: KEY, httpOnly: true, sameSite: 'lax' })
    expect(d.guard.mock.invocationCallOrder[0]).toBeLessThan(d.partition.mock.invocationCallOrder[0])
  })

  it('opens nothing with Magpie switched off, or a switch that cannot be read', async () => {
    const open = vi.fn()
    expect(await openMagpieSheetSession(deps({ switchedOn: () => false, open }))).toEqual({ ok: false, why: 'Magpie is switched off in Launch settings.' })
    expect(await openMagpieSheetSession(deps({ switchedOn: () => { throw new Error('torn') }, open }))).toMatchObject({ ok: false })
    expect(open).not.toHaveBeenCalled()
  })

  it('says why Magpie’s page did not start, and signs nothing in', async () => {
    const d = deps({ open: async () => ({ ok: false, why: 'Magpie is not installed yet.' }) })
    expect(await openMagpieSheetSession(d)).toEqual({ ok: false, why: 'Magpie is not installed yet.' })
    expect(d.partition).not.toHaveBeenCalled()
  })

  it('refuses a page address that is not the bare one for its port', async () => {
    const d = deps({ open: async () => ({ ok: true, port: 3433, url: `${PAGE}?k=${KEY}`, cookie: { name: 'magpie_web_3433', value: KEY } }) })
    const answer = await openMagpieSheetSession(d)
    expect(answer.ok).toBe(false)
    expect(JSON.stringify(answer)).not.toContain(KEY)
    expect(d.partition).not.toHaveBeenCalled()
  })

  it('never quotes the cookie when setting it fails', async () => {
    const d = deps({ setPartitionCookie: async () => { throw new Error(`bad cookie ${KEY}`) } })
    const answer = await openMagpieSheetSession(d)
    expect(answer).toEqual({ ok: false, why: 'Could not sign Cookrew in to Magpie’s page.' })
  })
})

describe('the sheet, drawn', () => {
  const noop = (): void => {}
  it('shows Magpie’s page in its own session once main answered', () => {
    const html = renderToStaticMarkup(<MagpieSheetView page={{ state: 'open', url: PAGE }} onClose={noop} onRetry={noop} onAsCard={noop} />)
    expect(html).toContain(`partition="${SETTINGS_SHEET_PARTITION}"`)
    expect(html).toContain(`src="${PAGE}"`)
    expect(html).toContain(SHEET_COPY.AS_CARD)
    expect(html).not.toContain(KEY)
  })

  it('says it is starting, and why it failed with a way to try again', () => {
    expect(renderToStaticMarkup(<MagpieSheetView page={{ state: 'asking' }} onClose={noop} onRetry={noop} onAsCard={noop} />)).toContain(SHEET_COPY.ASKING)
    const failed = renderToStaticMarkup(<MagpieSheetView page={{ state: 'failed', why: 'Magpie is switched off in Launch settings.' }} onClose={noop} onRetry={noop} onAsCard={noop} />)
    expect(failed).toContain('Magpie is switched off in Launch settings.')
    expect(failed).toContain(SHEET_COPY.RETRY)
    expect(failed).not.toContain('<webview')
  })
})

describe('openMagpieSettings opens the sheet where there is one', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window
    vi.resetModules()
  })

  const install = (sheet: boolean) => {
    const api = {
      getWorkspace: vi.fn(async () => ({ nodes: [] })),
      addNode: vi.fn(async () => {}),
      updateNode: vi.fn(async () => {}),
      magpieWebOpen: vi.fn(async () => ({ ok: true, url: PAGE, port: 3433, cardId: 'card', fresh: true })),
      ...(sheet ? { magpieSheetOpen: vi.fn(async () => ({ ok: true, url: PAGE })) } : {})
    }
    ;(globalThis as { window?: unknown }).window = { cookrew: api }
    return api
  }

  it('on the desktop with the sheet mounted: the sheet, and no card', async () => {
    const api = install(true)
    const { magpieSheet } = await import('../src/renderer/src/routing/magpie-sheet-store')
    const { openMagpieSettings } = await import('../src/renderer/src/routing/magpie-card')
    const unhost = magpieSheet.host()
    expect(await openMagpieSettings()).toBeNull()
    expect(magpieSheet.get()).toBe(true)
    expect(api.magpieWebOpen).not.toHaveBeenCalled()
    expect(api.addNode).not.toHaveBeenCalled()
    unhost()
    expect(magpieSheet.get()).toBe(false)
  })

  it('with no sheet mounted, or a bridge without it: the card, as before', async () => {
    const api = install(true)
    const { openMagpieSettings } = await import('../src/renderer/src/routing/magpie-card')
    expect(await openMagpieSettings()).toBeNull()
    expect(api.magpieWebOpen).toHaveBeenCalled()
    vi.resetModules()
    const older = install(false)
    const { magpieSheet } = await import('../src/renderer/src/routing/magpie-sheet-store')
    const unhost = magpieSheet.host()
    const again = await import('../src/renderer/src/routing/magpie-card')
    expect(await again.openMagpieSettings()).toBeNull()
    expect(older.magpieWebOpen).toHaveBeenCalled()
    expect(magpieSheet.get()).toBe(false)
    unhost()
  })
})
