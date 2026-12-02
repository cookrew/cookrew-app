/**
 * WHAT THE REPLICA LINE SAYS BEFORE THE COPY CAN BE DRAWN (QA 2026-12-01, load time).
 *
 * The run opens its line while the host frame and rrweb's chunk are still
 * loading (replica-run.ts), so the Mac's hello and snapshot are on their way at
 * the same time as the code. What arrives meanwhile is held here, already read
 * by the wire's own reader (shared/replica-wire.ts · readReplicaDown: nothing
 * else is held), and handed back in the order it came once the surface is ready.
 *
 * SIZED AGAINST THE BIGGEST GEN A PHONE TAKES (reviews 2026-12-02): a snapshot
 * the wire accepts that arrives whole while the code loads is drawn from the
 * hold, never sent again. Measured in what is KEPT, not in the text it came as:
 * a chunk's data and a batch's ops, plus EARLY_ENVELOPE_COST for each message.
 * (A plain chunk is JSON inside a JSON string; as text it is up to twice its
 * data, so a text measure would need 18 MiB for what this holds in 9.) The
 * worst valid case, a snapshot at REPLICA_SNAPSHOT_MAX, is the same payload the
 * applier itself holds while it assembles that snapshot after the code is
 * ready (replica-sequence.ts), and the hold hands the same strings over to it.
 *
 * PAST EITHER BOUND NOTHING PARTIAL IS KEPT: the hold lets go of everything,
 * holds nothing more, and says it overflowed. What a bounded hold keeps after
 * a drop cannot be proven whole, so it is never drawn; the run asks the Mac for
 * the gen again once the code is ready, or is the picture (replica-run.ts).
 */
import { REPLICA_QUEUE_MAX, REPLICA_SNAPSHOT_CHUNK, REPLICA_SNAPSHOT_MAX, type ReplicaDown } from '../../../shared/replica-wire'

/** The most chunks a snapshot inside REPLICA_SNAPSHOT_MAX has. */
const SNAPSHOT_PARTS_MAX = Math.ceil(REPLICA_SNAPSHOT_MAX / REPLICA_SNAPSHOT_CHUNK)
/** Messages beyond one whole gen: a hello again, a few changes more. */
const EARLY_MESSAGES_HEADROOM = 128
/** Payload beyond the biggest snapshot and its envelopes: changes that came while the code loaded. */
const EARLY_PAYLOAD_HEADROOM = 1024 * 1024

/** What each message costs beyond its payload: its fields, its object. */
export const EARLY_ENVELOPE_COST = 256
/** One hello, every chunk of the biggest snapshot, every batch a phone may be behind, and headroom: 700. */
export const EARLY_MESSAGES_MAX = 1 + SNAPSHOT_PARTS_MAX + REPLICA_QUEUE_MAX + EARLY_MESSAGES_HEADROOM
/** The biggest snapshot's payload and headroom: 9 MiB (its 172 envelopes take 43 KiB of the headroom). */
export const EARLY_PAYLOAD_MAX = REPLICA_SNAPSHOT_MAX + EARLY_PAYLOAD_HEADROOM

/** What one held message costs: its payload (a chunk's data, a batch's ops, a hello's title) and its envelope. */
export function earlyCost(message: ReplicaDown): number {
  const payload = message.t === 'rsnap' ? message.data : message.t === 'rmut' ? message.ops : message.t === 'rhello' ? message.title : message.data
  return EARLY_ENVELOPE_COST + payload.length
}

export interface EarlyHeld {
  /** The messages kept, in the order they came; none once the hold overflowed. */
  readonly messages: readonly ReplicaDown[]
  /** Something was let go of: what came cannot be drawn, and the gen must be asked for again. */
  readonly overflowed: boolean
}

export interface EarlyBuffer {
  push(message: ReplicaDown): void
  /** Everything held, or the overflow; the buffer is empty after. */
  take(): EarlyHeld
  /** Let go of everything, the overflow included (the run stopped or fell back). */
  clear(): void
}

export interface EarlyLimits {
  readonly messages?: number
  readonly payload?: number
}

export function createEarlyBuffer(limits: EarlyLimits = {}): EarlyBuffer {
  const messagesMax = limits.messages ?? EARLY_MESSAGES_MAX
  const payloadMax = limits.payload ?? EARLY_PAYLOAD_MAX
  let held: readonly ReplicaDown[] = []
  let size = 0
  let overflowed = false

  const push = (message: ReplicaDown): void => {
    if (overflowed) return
    const cost = earlyCost(message)
    if (held.length + 1 > messagesMax || size + cost > payloadMax) {
      held = []
      size = 0
      overflowed = true
      return
    }
    held = [...held, message]
    size += cost
  }

  const clear = (): void => {
    held = []
    size = 0
    overflowed = false
  }

  const take = (): EarlyHeld => {
    const out = { messages: held, overflowed }
    clear()
    return out
  }

  return { push, take, clear }
}
