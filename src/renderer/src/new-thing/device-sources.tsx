import { shownSentence, type ProviderOffer } from '../../../shared/cloud'
import { SANDBOX_ORDER_WORDS as COPY } from '../../../shared/cloud-words'
import { CrIcon } from '../icons'
import type { NewSource } from './NewSheet'

export interface DeviceSourceOptions {
  readonly surface: 'console' | 'desktop'
  readonly username: string | null
  readonly watch: boolean
}

export const CLOUD_CONSEQUENCE = 'Starts a sandbox on Cookrew’s server. It joins your account as a device, runs Claude Code on free DeepSeek, and is removed after 24 hours. The server can read what runs in it.'

export function deviceSources(options: DeviceSourceOptions, offer: ProviderOffer | undefined, offersProblem?: string | null, loading = false): NewSource[] {
  const { surface, username, watch } = options
  const console = surface === 'console'
  const room = offer?.online ? offer.sandboxes : null
  const provider = shownSentence(offer?.name) ?? 'Cookrew Cloud'
  const refusal = offersProblem ?? (loading ? 'Checking availability…' : !username ? 'Sign in to order a cloud sandbox.' : !room ? COPY.noProviders : room.free === 0 ? COPY.full : undefined)
  return [
    {
      id: 'cloud', name: 'Cloud sandbox', icon: <CrIcon name="remote-desktop" />,
      meta: room ? `Cookrew Cloud · free · 24 h · ${COPY.free(room.free, room.capacity)}` : 'Cookrew Cloud · free · 24 h',
      consequence: provider === 'Cookrew Cloud' ? CLOUD_CONSEQUENCE : <>{CLOUD_CONSEQUENCE} Hosted by {provider}.</>,
      primary: 'START CLOUD SANDBOX', refusal
    },
    {
      id: 'computer', name: 'A computer', icon: <CrIcon name="device" />,
      meta: console ? 'Sign in on it, or a code from a desktop' : 'With a one-time join code',
      consequence: console ? `Install Cookrew on it and sign in to @${shownSentence(username) ?? ''}, or show a join code from a desktop.` : username ? 'Verify your account to show a one-time join code for the other computer.' : 'Sign in to show a join code for the other computer.',
      primary: console ? 'DONE' : username ? 'SHOW A JOIN CODE' : 'SIGN IN'
    },
    {
      id: 'phone', name: 'A phone', icon: <CrIcon name="mobile" />,
      meta: console ? 'Sign in on the phone' : 'With a QR code from this computer',
      consequence: console ? 'Open console.cookrew.dev on the phone and sign in.' : 'Show a QR code to open Cookrew on this phone.',
      primary: console ? 'DONE' : 'PAIR THIS PHONE'
    },
    ...(!console && watch ? [{
      id: 'watch', name: 'A watch', icon: <CrIcon name="watch" />,
      meta: 'With a code typed on the watch', consequence: 'Show a pairing code to enter on your watch.', primary: 'PAIR THIS WATCH'
    }] : [])
  ]
}
