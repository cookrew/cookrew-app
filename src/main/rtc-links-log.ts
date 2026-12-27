import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import path from 'node:path'
import { ipv4Class } from './rtc-address'
import { cookrewHome } from './cookrew-home'

/**
 * WHAT BECAME OF EACH KNOCK FOR A DIRECT LINE (rtc-peer.ts), one JSON line a step:
 *
 *   {"knock":3,"step":"answered","stage":"plain","ms":41,"theirs":{"lan":1},"near":1,"ours":{"lan":1,"tailnet":1}}
 *   {"knock":3,"step":"opened","via":"lan","ms":380}
 *   {"knock":3,"step":"ended","why":"silent","s":412,"ice":"connected","connection":"connected"}
 *
 * `near` is how many of theirs are addresses on a network this machine offered an
 * address on. 0: the two share no LAN, and a plain knock opens only over a tailnet
 * or a route between their networks. More: they share one, or the device is at
 * another place that numbers its network the same.
 *
 * or one `refused` with why. A knock that was answered and has no `opened`
 * ends with "never opened" and the states it was left in. `knock` counts from
 * 1 each time the daemon starts.
 *
 * The device that knocked sends its own half later, over the sealed session
 * (native/core/console/direct_report.go), written with `"from":"viewer"` and the
 * time it happened: `missed` for each stage that opened nothing, `open` now and
 * then while a line is open, and `ended`, both with the line's round trips.
 *
 * KINDS AND COUNTS ONLY: never an address, a port, an SDP or who knocked.
 * The words are this file's own types, none of them a caller's.
 */

export const RTC_LINKS_MAX_BYTES = 1_000_000

export type RtcStage = 'plain' | 'stun' | 'turn'

/** Why a knock got no answer. */
export type RtcRefusal =
  /** The machine takes a knock from its owner's devices alone. */
  | 'no key'
  | 'not sealed'
  | 'no offer'
  | 'no account'
  /** Neither a published address nor a relay candidate to offer. */
  | 'no address'
  | 'bad offer'

const KINDS = ['lan', 'tailnet', 'loopback', 'public', 'name', 'other', 'srflx', 'relay'] as const
/** What a candidate is: a host by the network its address is on (`name`: hidden behind a .local name), else its type. */
export type CandidateKind = (typeof KINDS)[number]
export type CandidateCounts = Partial<Record<CandidateKind, number>>

export type RtcLinkStep =
  | { readonly step: 'refused'; readonly why: RtcRefusal; readonly stage?: RtcStage }
  | { readonly step: 'answered'; readonly stage: RtcStage; readonly ms: number; readonly theirs: CandidateCounts; readonly near: number; readonly ours: CandidateCounts }
  | { readonly step: 'opened'; readonly via: LinkKind; readonly ms: number }
  | { readonly step: 'ended'; readonly why: string; readonly s: number; readonly ice: string; readonly connection: string }

const ICE = ['new', 'checking', 'connected', 'completed', 'disconnected', 'failed', 'closed'] as const
const CONNECTION = ['new', 'connecting', 'connected', 'disconnected', 'failed', 'closed'] as const
/** The words a device may say; a step with any other is refused whole, so none of its own reaches the file. */
const VIEWER_WORDS = {
  stage: ['plain', 'stun', 'turn'],
  why: {
    missed: ['old-mac', 'unproved', 'unpaired', 'sealing', 'ice', 'timeout', 'no answer', 'failed'],
    open: [],
    ended: ['silent', 'disconnected', 'failed', 'closed', 'channel closed', 'closed here', 'stalled', 'at rest', 'network changed', 'session ended', 'other']
  },
  ice: ICE,
  connection: CONNECTION,
  via: ['lan', 'tailnet', 'stun', 'turn', 'unknown']
} as const
const VIEWER_NUMBERS = ['status', 'ms', 's', 'rtt50', 'rttMax'] as const

/** What the device that knocked saw. */
export interface RtcViewerStep {
  readonly step: 'missed' | 'open' | 'ended'
  /** Seconds before it was told. */
  readonly ago: number
  readonly stage?: string
  readonly why?: string
  readonly ice?: string
  readonly connection?: string
  readonly via?: string
  readonly status?: number
  readonly ms?: number
  readonly s?: number
  readonly rtt50?: number
  readonly rttMax?: number
}

export const RTC_REPORT_STEPS_MAX = 40
/** A step is some 150 bytes. */
export const RTC_REPORT_BYTES_MAX = 16 * 1024

/** The body of POST /api/rtc/report, or null for anything but known words and whole numbers. */
export function readRtcReport(body: unknown): readonly RtcViewerStep[] | null {
  const steps = (body as { steps?: unknown } | null)?.steps
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > RTC_REPORT_STEPS_MAX) return null
  return steps.every(isViewerStep) ? steps : null
}

function isViewerStep(value: unknown): value is RtcViewerStep {
  if (typeof value !== 'object' || value === null) return false
  const { step, ago, ...rest } = value as Record<string, unknown>
  if (step !== 'missed' && step !== 'open' && step !== 'ended') return false
  const words: Readonly<Record<string, readonly string[]>> = { ...VIEWER_WORDS, why: VIEWER_WORDS.why[step] }
  const numbers: readonly string[] = VIEWER_NUMBERS
  return isCount(ago) && Object.entries(rest).every(([key, said]) => (numbers.includes(key) ? isCount(said) : Object.hasOwn(words, key) && words[key].includes(said as string)))
}

const isCount = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0

/** 100.64/10, where a tailnet's addresses are. */
const TAILNET = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./

/** The network a host's address is on. */
function hostKind(host: string): CandidateKind {
  if (host.endsWith('.local')) return 'name'
  const kind = ipv4Class(host)
  if (kind === 'private') return TAILNET.test(host) ? 'tailnet' : 'lan'
  return kind === 'public' || kind === 'loopback' ? kind : 'other'
}

/** How many candidates of each kind an SDP holds. */
export function countCandidates(sdp: string): CandidateCounts {
  const kinds = sdp.split(/\r?\n/).flatMap((line): CandidateKind[] => {
    const parts = /^a=candidate:(.*)$/.exec(line)?.[1].split(' ')
    if (parts === undefined) return []
    const type = parts[parts.indexOf('typ') + 1]
    if (type === 'host') return [hostKind(parts[4] ?? '')]
    return [type === 'srflx' || type === 'relay' ? type : 'other']
  })
  return Object.fromEntries(KINDS.map((kind) => [kind, kinds.filter((k) => k === kind).length] as const).filter(([, n]) => n > 0))
}

/** An interface's address and mask; with no mask it counts for nothing. */
export interface Network {
  readonly address: string
  readonly netmask?: string
}

/** An IPv4 address as its number, or null. */
const numberOf = (ip: string): number | null => (ipv4Class(ip) === 'invalid' ? null : ip.split('.').reduce((sum, octet) => sum * 256 + Number(octet), 0))

/** How many of an SDP's host candidates are on one of these networks: a count, whatever the addresses are. */
export function countNear(sdp: string, networks: readonly Network[]): number {
  const hosts = sdp.split(/\r?\n/).flatMap((line) => {
    const parts = /^a=candidate:(.*)$/.exec(line)?.[1].split(' ') ?? []
    const host = parts[parts.indexOf('typ') + 1] === 'host' ? numberOf(parts[4] ?? '') : null
    return host === null ? [] : [host]
  })
  const same = (host: number, { address, netmask }: Network): boolean => {
    const [ours, mask] = [numberOf(address), numberOf(netmask ?? '')]
    return ours !== null && mask !== null && mask !== 0 && ((host & mask) >>> 0) === ((ours & mask) >>> 0)
  }
  return hosts.filter((host) => networks.some((network) => same(host, network))).length
}

/** What a link runs on. */
export type LinkKind = CandidateKind | 'stun' | 'turn' | 'unknown'

/** The kind of a link's name (rtc-peer.ts · rtcPairName), which may be an address. */
export function linkKind(name: string | null): LinkKind {
  if (name === null) return 'unknown'
  if (name.startsWith('turn:')) return 'turn'
  return name === 'direct:stun' ? 'stun' : hostKind(name)
}

/** A step as the file takes it: this machine's own, or a device's. */
export type RtcLinkEntry = (RtcLinkStep & { readonly knock?: number }) | ({ readonly from: 'viewer'; readonly at: string } & Omit<RtcViewerStep, 'ago'>)

/** A device's step at the time it happened, by this machine's clock. */
export const viewerEntry = ({ ago, ...step }: RtcViewerStep, now: number = Date.now()): RtcLinkEntry => ({
  at: new Date(Math.max(0, now - ago * 1000)).toISOString(),
  from: 'viewer',
  ...step
})

export const rtcLinksFile = (): string => path.join(cookrewHome(), 'logs', 'rtc-links.jsonl')

/** Appends one line; past RTC_LINKS_MAX_BYTES the file becomes `.1` and starts again. */
export function appendRtcLink(entry: RtcLinkEntry, file: string = rtcLinksFile()): void {
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > RTC_LINKS_MAX_BYTES) renameSync(file, `${file}.1`)
    appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 })
  } catch (error) {
    console.error('A direct line’s step could not be written:', error)
  }
}
