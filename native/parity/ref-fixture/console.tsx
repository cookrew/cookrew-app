// The console's page (console-main.tsx) on fake parts, for P8's references
// (native/parity/ref-p8.mjs): /console.html?scene=<name> from console-scenes.json.
// The machines are the real console-devices.ts over the scene's registry rows
// and Studio's fleet; the session, gate, runtime, router and push are stores
// that say what the scene says. Nothing here reaches a host.
import React from 'react'
import ReactDOM from 'react-dom/client'
import '@repo/src/renderer/src/styles.css'
import '@repo/src/renderer/src/night.css'
import '@repo/src/renderer/src/zoom/ink-theme.css'
import '@repo/src/renderer/src/zoom/root-theme.css'
import '@repo/src/renderer/src/phone-type.css'
import { applyColorScheme, applyTheme, storedTheme } from '@repo/src/renderer/src/color-scheme'
import { ConsoleShell } from '@repo/src/renderer/src/console/ConsoleShell'
import '@repo/src/renderer/src/console/console.css'
import { NewerBuildView } from '@repo/src/renderer/src/console/NewerBuild'
import { ConsolePairView } from '@repo/src/renderer/src/console/ConsolePairPage'
import { InvitePageView, type InvitePageViewProps } from '@repo/src/renderer/src/console/ConsoleInvite'
import { createConsoleDevices } from '@repo/src/renderer/src/console/console-devices'
import { parseAccountMachines } from '@repo/src/shared/zoom-fleet'
import data from './console-scenes.json'
import * as relay from '@repo/src/renderer/src/relay-machine-call'

type Scene = { view: string; gauges?: 'reading' | 'wait'; gate?: string; line?: boolean; notice?: boolean; menu?: boolean; newer?: boolean; clouds?: boolean; orders?: boolean; sheet?: boolean; sandbox?: string; rooms?: boolean; own?: 'none' }
const name = new URLSearchParams(location.search).get('scene') ?? 'signin'
const scene = (data.scenes as Record<string, Scene>)[name]
if (!scene) throw new Error(`no scene ${name}`)

const store = <T,>(value: T) => {
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    subscribe: (fn: () => void) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    }
  }
}
const nothing = async (): Promise<void> => undefined

const gateOpen = scene.gate === 'open'
const devices = createConsoleDevices({
  account: async () => {
    // 'none': a guest with no machine of its own, only a sandbox shared with it.
    const machines = parseAccountMachines(scene.own === 'none' ? [] : data.desktops, null)
    return machines ? { ok: true, machines } : { ok: false, reason: 'malformed' }
  },
  fleetOf: async (id) => (id === data.studio ? data.fleet : null),
  why: () => null,
  gateOpen: () => gateOpen,
  onReproof: () => undefined,
  onSignedOut: () => undefined
})
devices.start()
devices.gateChanged()

const view =
  scene.view === 'devices' ? { kind: 'devices', wants: null, ...(scene.sandbox ? { selectedSandbox: scene.sandbox } : {}) } : scene.view === 'entering' ? { kind: 'entering', machine: data.studio } : { kind: scene.view }
const runtime = {
  ...store({ view, notice: scene.notice ? data.notice : null }),
  boot: nothing,
  signIn: async () => ({ ok: false, message: data.signInLine }),
  signOut: nothing,
  open: () => undefined,
  leave: () => undefined,
  keyRefused: () => undefined,
  dismissNotice: () => undefined
}
const signedIn = scene.view !== 'sign-in' && scene.view !== 'starting'
const session = {
  ...store(signedIn ? { status: 'signed-in', username: data.username } : { status: 'signed-out' }),
  token: () => 'token',
  fresh: async () => 'token',
  refused: () => undefined,
  boot: nothing
}
const gate = {
  ...store(gateOpen ? { status: 'open', until: Date.now() + 3_600_000 } : { status: 'closed', ways: { passkey: false, password: true }, line: null, busy: false }),
  check: nothing,
  withPasskey: nothing,
  withPassword: nothing
}
const push = {
  ...store({ status: 'blocked', line: null, rows: data.pushRows }),
  check: nothing,
  turnOn: nothing,
  turnOff: nothing,
  remove: nothing
}
const router = { ...store({ kind: 'devices' }), go: () => undefined }
// The sandbox panel asks the registry for the offers and the account's orders: the scene's, else none.
const registry = async (method: string, path: string) => {
  if (method === 'GET' && path === '/v2/providers') return { status: 200, body: { providers: scene.clouds ? data.providers : [] } }
  if (method === 'GET' && path === '/v2/me/cloud-sandboxes') return { status: 200, body: { orders: scene.orders ? data.orders : [] } }
  // The account's rooms (console/SelectedSandbox.tsx, console-shared-rooms.ts): only where the scene is about one.
  if (method === 'GET' && path === '/v2/me/rooms') return { status: 200, body: { rooms: scene.sandbox || scene.rooms ? ((data as { rooms?: unknown[] }).rooms ?? []) : [] } }
  return { status: 404, body: { error: 'not_found' } }
}
const parts = { config: { apiOrigin: 'https://api.example', authOrigin: data.authOrigin }, registry, session, gate, devices, router, runtime, paths: {}, push } as never

// RelayGaugeLine's question (zoom/RelayGaugeLine.tsx): Studio answers with the fixture's reading,
// or never (the line waiting); anyone else, nothing. Set before the devices view first asks.
if (scene.gauges) {
  const gaugesOf = (id: string): Promise<unknown | null> =>
    scene.gauges === 'wait' ? new Promise(() => undefined) : Promise.resolve(id === data.studio ? data.gauges : null)
  ;(relay as unknown as { __refSetRelayMachines: (m: unknown) => void }).__refSetRelayMachines({
    gaugesOf,
    fleetOf: async () => null,
    call: async () => ({ status: 404, body: null }),
    why: () => null
  })
}

applyColorScheme(true)
applyTheme(storedTheme())
document.body.classList.add('cr-ink')
// console.cookrew.dev/pair (P5): ConsolePairView alone, in its states — the ceremony's own
// network is console-pair.ts', and this page is what it draws.
if (scene.view === 'pair') {
  const pair = scene as unknown as {
    stage?: { kind: string; message?: string; words?: string[]; action?: string }
    who?: string
    code?: string
    busy?: boolean
    wait?: number
  }
  const stage = pair.stage ? ({ kind: pair.stage.kind, message: pair.stage.message ?? '', action: pair.stage.action ?? 'retry', words: pair.stage.words ?? [] } as never) : null
  const who = pair.who ? ({ status: 'signed-in', username: pair.who } as const) : ({ status: 'signed-out' } as const)
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <ConsolePairView stage={stage} who={who} code={pair.code ?? ''} busy={pair.busy ?? false} wait={pair.wait ?? 0} onCode={() => undefined} onGo={() => undefined} onSignOut={() => undefined} />
    </React.StrictMode>
  )
} else if (scene.view === 'invite') {
  // console.cookrew.dev/invite#<token> (P5): ConsoleInvite's page from its states, as ConsoleShell draws it.
  const invite = scene as unknown as {
    kind: string
    owner?: string
    workspace?: string
    account?: string
    alreadyMember?: boolean
    endsAt?: number
    message?: string
    line?: string
    username?: string
    signingIn?: boolean
  }
  const room = { id: 'r1', account: invite.account ?? 'drej', workspace: invite.workspace ?? 'Ops', owner: invite.owner ?? 'drej' }
  const state = (
    invite.kind === 'preview' || invite.kind === 'already'
      ? { kind: invite.kind, preview: { room, expiresAt: invite.endsAt ?? Date.now() + 86400000, ...(invite.alreadyMember ? { alreadyMember: true } : {}) }, joining: false, line: invite.line ?? null }
      : invite.kind === 'joined'
        ? { kind: 'joined', room: { ...room, deviceId: '0f3c9a1e-1d2b-4c3a-8e4f-5a6b7c8d9e0f', members: [], state: 'open', createdAt: 0, endsAt: 0, lastMessageAt: 0 } }
        : invite.kind === 'failed'
          ? { kind: 'failed', message: invite.message ?? 'That did not work. Try again in a moment.' }
          : { kind: invite.kind }
  ) as InvitePageViewProps['state']
  const props: InvitePageViewProps = {
    state, username: invite.username ?? null, now: Date.now(), signInLine: invite.line ?? null,
    onJoin: () => undefined, onSignIn: () => undefined, onCreateAccount: () => undefined,
    signingIn: invite.signingIn ?? false, onRetry: () => undefined, onMachines: () => undefined
  }
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <InvitePageView {...props} />
    </React.StrictMode>
  )
} else ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ConsoleShell parts={parts} />
    <NewerBuildView newer={!!scene.newer} updating={false} onUpdate={() => undefined} />
  </React.StrictMode>
)
// The sign-in line is the button's own answer: pressed once.
if (scene.line) setTimeout(() => (document.querySelector('.cd-primary') as HTMLButtonElement | null)?.click(), 400)
