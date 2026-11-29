/**
 * A TURN LINK CARRIES THE PLANE ONLY WHILE IT IS FASTER THAN THE RELAY.
 *
 * Connected is not better. Measured on the owner's Mac (2026-11-29), UDP to
 * the HK node was about three times slower than the warm HTTPS relay through
 * the same node (489 vs 162 ms p50, jitter 154 to 1262 ms). So a link the Mac
 * names `turn:<node>` (path/rtc-adopt.ts) is adopted only when its own ping
 * p50 is at least 20% under what the relay measures for the same machine: the
 * smoothed round trip of the requests the page made on it (path-link.ts ·
 * latencyMs, read while the plane is still the relay). While it carries the
 * plane it is sampled again every TURN_RECHECK_MS against that same relay
 * figure, and let go the first time it is not. LAN and tailnet links are never
 * asked.
 *
 * The relay figure is a request's round trip and the link's a ping's, so the
 * comparison leans a few milliseconds toward TURN; 20% is far more than that.
 */
import type { RtcLink } from './rtc-link'

/** The link's p50 must be at most this fraction of the relay's. */
export const TURN_GAIN = 0.8
export const TURN_SAMPLES = 5
export const TURN_SAMPLE_GAP_MS = 200
/** Samples per re-check while the link carries the plane. */
export const TURN_RECHECK_SAMPLES = 3
export const TURN_RECHECK_MS = 60_000
/** After a TURN link lost to the relay, knocks ask for no TURN for this long (path/companion.ts). */
export const TURN_SLOW_COOLDOWN_MS = 10 * 60_000
/** How every slower verdict begins. */
export const TURN_SLOWER = 'slower than the relay'

export type TurnVerdict =
  | { readonly ok: true; readonly p50: number; readonly relayMs: number }
  | { readonly ok: false; readonly why: string }

export const turnFaster = (p50: number | null, relayMs: number | null): boolean =>
  p50 !== null && relayMs !== null && p50 <= relayMs * TURN_GAIN

const slower = (p50: number, relayMs: number): string => `${TURN_SLOWER} (${Math.round(p50)} vs ${Math.round(relayMs)} ms)`

/** May this TURN link carry the plane: its own p50 against the relay's latency now. */
export const checkTurnLink = async (
  link: Pick<RtcLink, 'sampleRtt'>,
  relayMs: () => number | null,
  samples: number = TURN_SAMPLES
): Promise<TurnVerdict> => {
  const relay = relayMs()
  if (relay === null) return { ok: false, why: 'no relay measure yet' }
  const p50 = await link.sampleRtt(samples, TURN_SAMPLE_GAP_MS).catch(() => null)
  if (p50 === null) return { ok: false, why: 'no pong' }
  return turnFaster(p50, relay) ? { ok: true, p50, relayMs: relay } : { ok: false, why: slower(p50, relay) }
}

export interface TurnWatch {
  readonly link: Pick<RtcLink, 'sampleRtt'>
  /** The relay's latency when the link was adopted. */
  readonly baselineMs: number
  readonly everyMs?: number
  /** It is no longer faster: once, and the watch stops. */
  readonly onSlow: (why: string) => void
}

/** Re-check an adopted TURN link on a clock; the returned function stops it. */
export const watchTurnLink = (watch: TurnWatch): (() => void) => {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const schedule = (): void => {
    timer = setTimeout(() => void tick(), watch.everyMs ?? TURN_RECHECK_MS)
  }
  const tick = async (): Promise<void> => {
    const p50 = await watch.link.sampleRtt(TURN_RECHECK_SAMPLES, TURN_SAMPLE_GAP_MS).catch(() => null)
    if (stopped) return
    // No pong is the heartbeat's to judge (path/rtc-link.ts); a slow one is this watch's.
    if (p50 !== null && !turnFaster(p50, watch.baselineMs)) {
      stopped = true
      watch.onSlow(slower(p50, watch.baselineMs))
      return
    }
    schedule()
  }
  schedule()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
