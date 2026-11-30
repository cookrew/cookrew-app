import { createRoot } from 'react-dom/client'
import App from '../../../../src/renderer/src/App'
import { cookrew, type CookrewApi } from '../../../../src/renderer/src/api'
import { createDemoApi } from '../../../../src/renderer/src/demo-api'
import { demoSources } from '../../../../src/renderer/src/use/demo-sources'
import { blockedSourceList } from '../../../../src/shared/use-sources'
import '../../../../src/renderer/src/styles.css'

const demo = createDemoApi()
const allSources = demoSources()
const sources = { ...allSources, screens: allSources.screens.slice(0, 1),
  ...(new URLSearchParams(location.search).has('phone-screen') ? { phoneScreen: true as const } : {}) }
let locked = new URLSearchParams(location.search).has('locked')
let picks = 0
let lastPick: Parameters<NonNullable<CookrewApi['openUseSource']>>[0] | null = null
// ?hold keeps the password in flight until the test lets it go.
let release: () => void = () => undefined
const held = new URLSearchParams(location.search).has('hold')
// The workspace as it was before the last pick: the pull answers it, so only the push carries the card.
let beforePick: Awaited<ReturnType<CookrewApi['getWorkspace']>> | null = null
// A throwaway X25519 public key made in this page. No connection to the host Mac is made.
const fixtureKey = crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])
  .then((pair) => crypto.subtle.exportKey('spki', (pair as CryptoKeyPair).publicKey))
  .then((raw) => btoa(String.fromCharCode(...new Uint8Array(raw))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''))

Object.assign(window, { COOKREW_MOBILE: 1, remoteDesktopPicks: () => picks, remoteDesktopLastPick: () => lastPick, releaseUnlock: () => release() })
const overrides: Partial<CookrewApi> = {
  useSources: async () => locked ? blockedSourceList({
    id: 'locked', platform: 'darwin', then: null, detail: null, lastSeenAt: null, until: null, waiting: false,
    build: { settingsName: 'Cookrew', sourceBuild: false, restart: 'self', agents: 'keep' }
  }) : sources,
  remoteUnlockBegin: async () => ({ ok: true, key: await fixtureKey, challenge: 'fixture-challenge' }),
  remoteUnlock: async () => {
    if (held) await new Promise<void>((resolve) => { release = resolve })
    locked = false
    return { ok: true, outcome: 'unlocked' }
  },
  openUseSource: async (pick) => {
    picks += 1
    lastPick = pick
    beforePick = await demo.getWorkspace()
    return demo.openUseSource!(pick)
  },
  getWorkspace: async () => beforePick ?? demo.getWorkspace(),
  // The HTTP acknowledgement can reach the browser before the workspace push.
  onWorkspaceState: (onState) => demo.onWorkspaceState((state) => {
    setTimeout(() => onState(state), 350)
  })
}
Object.assign(cookrew(), demo, overrides)
// Every load is a new device: a key an earlier test pinned would read as a changed one.
const forgetPins = new Promise<void>((resolve) => {
  const request = indexedDB.deleteDatabase('cookrew-unlock') // unlock-vault.ts · DATABASE
  request.onsuccess = request.onerror = request.onblocked = () => resolve()
})
void forgetPins.then(() => createRoot(document.getElementById('root')!).render(<App />))
