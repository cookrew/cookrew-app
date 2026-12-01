import { shownSentence, type ProviderOffer } from '../../../shared/cloud'
import { SANDBOX_ORDER_WORDS as COPY } from '../../../shared/cloud-words'
import { CrIcon } from '../icons'
import type { NewSource } from './NewSheet'
import { PAIR_COPY } from './pair-code'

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
      meta: console ? 'Sign in on it, or a pair code from a desktop' : PAIR_COPY.META,
      consequence: console ? `Install Cookrew on it and sign in to @${shownSentence(username) ?? ''}, or type a pair code from a desktop’s New device.` : username ? PAIR_COPY.CONSEQUENCE.computer : 'Sign in to show a pair code for the other computer.',
      primary: console ? 'DONE' : username ? PAIR_COPY.PRIMARY : 'SIGN IN'
    },
    {
      id: 'phone', name: 'A phone', icon: <CrIcon name="mobile" />,
      meta: console ? 'Sign in on the phone, or a pair code' : PAIR_COPY.META,
      consequence: console ? 'Open console.cookrew.dev/pair on the phone and type a pair code from a desktop’s New device, or sign in there.' : username ? PAIR_COPY.CONSEQUENCE.phone : 'Sign in to show a pair code for the phone.',
      primary: console ? 'DONE' : username ? PAIR_COPY.PRIMARY : 'SIGN IN'
    },
    ...(!console && watch ? [{
      id: 'watch', name: 'A watch', icon: <CrIcon name="watch" />,
      meta: PAIR_COPY.META, consequence: username ? PAIR_COPY.CONSEQUENCE.watch : 'Sign in to show a pair code for the watch.', primary: username ? PAIR_COPY.PRIMARY : 'SIGN IN'
    }] : [])
  ]
}
