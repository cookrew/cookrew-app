import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import path from 'node:path'
import { ipv4Class } from './rtc-address'
import { cookrewHome } from './cookrew-home'

/**
 * WHAT BECAME OF EACH KNOCK FOR A DIRECT LINE (rtc-peer.ts), one JSON line a step:
 *
 *   {"knock":3,"step":"answered","stage":"plain","ms":41,"theirs":{"lan":1},"ours":{"lan":1,"tailnet":1}}
 *   {"knock":3,"step":"opened","via":"lan","ms":380}
 *   {"knock":3,"step":"ended","why":"silent","s":412,"ice":"connected","connection":"connected"}
 *
 * or one `refused` with why. A knock that was answered and has no `opened`
 * ends with "never opened" and the states it was left in. `knock` counts from
 * 1 each time the daemon starts.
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
  | { readonly step: 'answered'; readonly stage: RtcStage; readonly ms: number; readonly theirs: CandidateCounts; readonly ours: CandidateCounts }
  | { readonly step: 'opened'; readonly via: LinkKind; readonly ms: number }
  | { readonly step: 'ended'; readonly why: string; readonly s: number; readonly ice: string; readonly connection: string }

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

/** What a link runs on. */
export type LinkKind = CandidateKind | 'stun' | 'turn' | 'unknown'

/** The kind of a link's name (rtc-peer.ts · rtcPairName), which may be an address. */
export function linkKind(name: string | null): LinkKind {
  if (name === null) return 'unknown'
  if (name.startsWith('turn:')) return 'turn'
  return name === 'direct:stun' ? 'stun' : hostKind(name)
}

export const rtcLinksFile = (): string => path.join(cookrewHome(), 'logs', 'rtc-links.jsonl')

/** Appends one line; past RTC_LINKS_MAX_BYTES the file becomes `.1` and starts again. */
export function appendRtcLink(entry: RtcLinkStep & { readonly knock?: number }, file: string = rtcLinksFile()): void {
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > RTC_LINKS_MAX_BYTES) renameSync(file, `${file}.1`)
    appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 })
  } catch (error) {
    console.error('A direct line’s step could not be written:', error)
  }
}
