// DEVICES IN LAUNCH SETTINGS (routing/SheetDevices.tsx): the account's computers,
// which are the devices that can run Cookrew, one row each, with the New device
// sheet as the one way to add one. A phone, a watch or a browser is a control
// device and has no row here.
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SHEET_DEVICES_COPY, SheetDevicesView, sheetDeviceCaption, sheetDeviceRows, type SheetDevicesViewProps } from '../src/renderer/src/routing/SheetDevices'
import type { MagpieRemoteState } from '../src/renderer/src/routing/magpie-remote-store'
import type { AccountMachine } from '../src/shared/zoom-fleet'

const machine = (over: Partial<AccountMachine> = {}): AccountMachine => ({
  id: 'm-solis',
  name: 'Solis-Core',
  online: true,
  lastSeenAt: 1,
  appVersion: '0.6.91',
  profile: null,
  workspaces: [],
  current: false,
  ...over
})

const remote = (over: Partial<MagpieRemoteState> = {}): MagpieRemoteState => ({
  list: {
    signedIn: true,
    forwarder: 3428,
    sealed: true,
    problem: null,
    desktopsKnown: true,
    desktops: [{ id: 'm-solis', name: 'Solis-Core', online: true, providerId: null, os: 'linux', arch: 'x64' }]
  },
  readProblem: null,
  busy: [],
  problems: {},
  ...over
})

const view = (over: Partial<SheetDevicesViewProps> = {}): string =>
  renderToStaticMarkup(<SheetDevicesView machines={[machine()]} problem={null} remote={remote()} onUse={() => undefined} onStop={() => undefined} onNew={() => undefined} {...over} />)

describe('the devices list', () => {
  it('puts this computer first, then the other computers, then the sandboxes, online first by name', () => {
    const rows = sheetDeviceRows([
      machine({ id: 'c', name: 'Charlie', online: true }),
      machine({ id: 'b', name: 'Bravo', online: false }),
      machine({ id: 'a', name: 'Alpha', online: true }),
      machine({ id: 'me', name: 'This Mac', current: true, online: false }),
      machine({ id: 's', name: 'A sandbox', sandbox: { by: 'a', at: 1 } })
    ])
    expect(rows.map((m) => m.name)).toEqual(['This Mac', 'Alpha', 'Charlie', 'Bravo', 'A sandbox'])
  })

  it('says whose sandbox a machine is, and how much it holds', () => {
    const nameOf = (id: string): string | null => (id === 'm-solis' ? 'Solis-Core' : null)
    expect(sheetDeviceCaption(machine({ workspaces: [{ id: 'w', name: 'House' }] }), nameOf)).toBe('1 workspace')
    expect(sheetDeviceCaption(machine({ workspaces: [{ id: 'w', name: 'a' }, { id: 'v', name: 'b' }] }), nameOf)).toBe('2 workspaces')
    expect(sheetDeviceCaption(machine({ workspaces: [], sandbox: { by: 'm-solis', at: 1 } }), nameOf)).toBe('Sandbox on Solis-Core')
    expect(sheetDeviceCaption(machine({ workspaces: [], sandbox: { by: 'gone', at: 1 } }), nameOf)).toBe('Sandbox on another computer')
    expect(sheetDeviceCaption(machine({ workspaces: [], sandbox: { by: 'x', at: 1, hostedBy: { account: 'cookrew-cloud', orderId: 'ord-1' } } }), nameOf)).toBe('Cloud sandbox · cookrew-cloud')
  })

  it('draws one row per computer with its state, and the New device row', () => {
    const html = view({ machines: [machine({ current: true, name: 'This Mac', workspaces: [{ id: 'w', name: 'House' }] }), machine()] })
    expect(html.match(/class="ls-row" data-device=/g)).toHaveLength(2)
    expect(html).toContain('This Mac')
    expect(html).toContain(SHEET_DEVICES_COPY.THIS)
    expect(html).toContain('1 workspace · online')
    expect(html).toContain('data-row="new-device"')
    expect(html).toContain(SHEET_DEVICES_COPY.ADD_NOTE)
  })

  it('still offers to add a device when the account lists no other computer', () => {
    const html = view({ machines: [machine({ current: true })], remote: null })
    expect(html).toContain('data-row="new-device"')
    expect(html).not.toContain('No other computer')
  })

  it('says why the list is empty when the registry did not answer', () => {
    const html = view({ machines: [], problem: SHEET_DEVICES_COPY.NO_ANSWER })
    expect(html).toContain('cookrew.dev did not answer')
  })

  it('offers Use its Magpie only for another computer, and Stop using when it is in use', () => {
    const html = view()
    expect(html).toContain(SHEET_DEVICES_COPY.USE)
    expect(renderToStaticMarkup(<SheetDevicesView machines={[machine({ current: true })]} problem={null} remote={remote()} onUse={() => undefined} onStop={() => undefined} />)).not.toContain(SHEET_DEVICES_COPY.USE)
    const inUse = remote({ list: { ...remote().list!, desktops: [{ id: 'm-solis', name: 'Solis-Core', online: true, providerId: 'solis-core', os: 'linux', arch: 'x64' }] } })
    const using = view({ remote: inUse })
    expect(using).toContain(SHEET_DEVICES_COPY.STOP)
    expect(using).toContain('Models as solis-core/…')
  })

  it('holds Use its Magpie while the other computer is offline, and shows a failed try', () => {
    const offline = view({ machines: [machine({ online: false })] })
    expect(offline).toMatch(/<button[^>]*disabled=""[^>]*>Use its Magpie/)
    const failed = view({ remote: remote({ problems: { 'm-solis': 'Not now.' } }) })
    expect(failed).toContain('Not now.')
  })

  it('leaves out the New device row where the sheet cannot open it', () => {
    expect(view({ onNew: undefined })).not.toContain('data-row="new-device"')
  })
})
