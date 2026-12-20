import type { OrderState } from './cloud'

/** What main answers the owner's window about Cookrew Cloud: a value, or a sentence for a person. */
export type CloudAnswer<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly why: string }

/** Cookrew Cloud models on this device, as main/cloud/models.ts reads them from Magpie (never the pass). */
export interface CloudModelsStatus {
  readonly on: boolean
  readonly models: readonly string[]
  /** When this device renews its pass; null while off. */
  readonly renewsAt: number | null
}

/**
 * COOKREW CLOUD IN THIS APP'S WORDS (shared/cloud.ts): what main answers and
 * what the Routing panel and Your computers draw. Another party's sentence
 * (the registry's, the gateway's, an order's) is never one of these: it goes
 * through shownSentence and is shown as its own, as text.
 */

export const MODELS_WORDS = {
  head: 'Cookrew Cloud',
  offer: 'Use Cookrew Cloud models (DeepSeek, free daily allowance)',
  offerShort: 'DeepSeek, free daily allowance',
  turningOn: 'Turning on…',
  turnOff: 'Turn off',
  turningOff: 'Turning off…',
  models: (list: readonly string[]): string => `Models: ${list.join(', ')}`,
  today: (used: string, daily: string): string => `Today: ${used} of ${daily}`,
  todayUnknown: 'Today’s use is not known yet.',
  on: 'On',
  off: 'Cookrew Cloud is off on this computer.',
  notOffered: 'Cookrew Cloud is not offering models right now. Try again later.',
  tooMany: 'Too many tries on this computer. Try again in an hour.',
  passRefused: 'Cookrew Cloud no longer takes this computer’s pass. Turn it off and on again.',
  paused: 'Cookrew Cloud has given out everyone’s allowance for today. It is back after midnight, China time.',
  limit: 'You have used today’s allowance. It is back after midnight, China time.',
  gatewayDown: 'Cookrew Cloud’s models did not answer just now.',
  unreadable: 'Cookrew Cloud answered something this app could not read.',
  revokeLater: 'Turned off here, but cookrew.dev could not be told yet. It is told again later; the pass ends by itself within a day.',
  switched: 'This computer’s account changed while Cookrew Cloud was turning on. Try again.'
} as const

/** What an order's state means to the person who ordered it. */
export const ORDER_STATE_WORDS: Record<OrderState, string> = {
  queued: 'Waiting for a slot',
  starting: 'Starting',
  // Joined already: what is left is its models, workspace and agent (sandbox-boot.ts).
  joined: 'Setting up its agent',
  ready: 'Ready',
  failed: 'Failed',
  ending: 'Ending',
  ended: 'Ended'
}

export const SANDBOX_ORDER_WORDS = {
  head: 'Cloud sandboxes',
  lede: 'A sandbox device of your own, run for a day on a Cookrew Cloud server, using Cookrew Cloud models.',
  reads: (provider: string): string => `${provider}’s server can read what runs in a sandbox it hosts.`,
  free: (free: number, capacity: number): string => `${free} of ${capacity} free`,
  offline: 'Not taking orders right now',
  none: 'No cloud sandbox yet.',
  noProviders: 'No Cookrew Cloud server is offering sandboxes right now.',
  create: 'New sandbox',
  creating: 'Ordering…',
  task: 'First task (optional)',
  remove: 'Remove',
  removing: 'Removing…',
  /** A failed order's own button: the same server and first task, ordered again. */
  retry: 'Try again',
  dismiss: 'Dismiss',
  ended: (name: string): string => `${name} ended.`,
  alreadyEnded: (name: string): string => `${name} had already ended.`,
  slowEnd: 'Sending the sandbox its stop is taking a while; it will end without you.',
  says: 'It says:',
  limit: 'You already have a cloud sandbox. Remove it first.',
  full: 'Every cloud sandbox is taken right now. Try again later.',
  gone: 'That server is not offering sandboxes now.',
  sandboxDevice: 'A sandbox cannot order sandboxes.',
  notOrder: 'That is not one of your cloud sandboxes.',
  badOrder: 'That order could not be sent: check its name and first task.',
  unreadable: 'cookrew.dev answered something this app could not read.'
} as const

/** The registry's own words for why it could not be asked at all. */
export const REGISTRY_WORDS = {
  offline: 'cookrew.dev did not answer.',
  signedOut: 'Sign in on this computer first.',
  expired: 'This computer’s session ended; sign in again.',
  saidNo: (code: string): string => `cookrew.dev said no (${code}).`
} as const
