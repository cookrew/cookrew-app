import { X509Certificate, createHash } from 'node:crypto'
import { canonicalJson } from '../shared/canonical-json'
import type { AccountFile } from './account-v2'
import { signWithDevice } from './account-v2'
import { reachSlots } from './reach-slots'

/**
 * THE REACH CARD: how to get to this Mac, said once, signed.
 *
 * cookrew.dev stores directory facts, never canvas content (architecture P1),
 * and "where this desktop answers" is exactly such a fact. The phone gets the
 * card, races the addresses in it, and keeps the first one whose certificate
 * matches the fingerprint the card names — so a direct connection is never
 * trust-on-first-use, and the registry cannot silently point a phone at
 * something else. That is what the signature is for: the registry is a
 * repeater here, not an authority.
 *
 * THREE RULES THAT ARE EASY TO GET WRONG:
 *
 *   HTTPS ONLY. The plain-HTTP listener exists so a mistyped scheme can be
 *   redirected; it has no certificate and therefore no way to be verified.
 *   Publishing it would hand out an address that cannot be checked.
 *
 *   NO TOKEN. mobileEndpointList spells its URLs with `?token=` on them, ready
 *   to be printed by `cookrew mobile`. Those exact strings must never reach
 *   the registry — the reach card is a directory entry, not a credential.
 *
 *   NOTHING WITHOUT AN ACCOUNT, AND NOTHING WHEN REACHABILITY IS OFF. Both are
 *   the owner saying no, and a publish that ignores either is a Mac that
 *   advertises itself after being told not to.
 *
 * AND ONE MORE, LEARNED THE EXPENSIVE WAY: `at` is an ISO 8601 STRING. It was
 * a number here, which the registry refuses with 400 bad_reach — and because
 * `registerDesktop` ANSWERS a refusal rather than throwing one, the publisher
 * logged "reach published", cached the card as sent, and then never tried
 * again because nothing had changed. A publish path that cannot tell a 204
 * from a 400 will happily report success forever, so `last` is now set only
 * after the registry has actually taken the card.
 */

export type ReachAddress = {
  readonly url: string
  readonly certFp: string
}

export type ReachCard = {
  readonly deviceId: string
  readonly lan: readonly ReachAddress[]
  readonly tailnet: ReachAddress | null
  readonly relay: boolean
  /** ISO 8601 to the millisecond — the registry's `at` is a string. */
  readonly at: string
}

/** The registry's own cap, decided once beside the slot rule. */
export { LAN_MAX } from './reach-slots'

export type SignedReach = {
  readonly reach: ReachCard
  readonly sig: string
}

/**
 * A RELAY NODE LINE THIS MAC HOLDS (relay-pass-line*.ts): the node and the
 * origin of the pass its line stands on — the registry's own word.
 */
export type ReachNode = {
  readonly id: string
  readonly origin: string
}

/** The registry's own cap (registry/src/v2-reach-nodes.ts · REACH_NODES_MAX): a longer list is taken as none. */
export const REACH_NODES_MAX = 4

/**
 * WHAT IS SENT: the signed card, and the node lines BESIDE it.
 *
 * Not inside the card and not signed, for the reason `trusted` is not: the
 * signature covers exactly the members the registry's reader names
 * (registry/src/v2-reach.ts · cardOf), so a field added inside would fail
 * every verification and an older registry would refuse the whole card. And
 * nothing needs signing: the registry keeps an entry only if it is one of its
 * own relay nodes at its own configured origin (v2-reach-nodes.ts).
 */
export type PublishedReach = SignedReach & {
  readonly nodes: readonly ReachNode[]
}

/** The certificate's SHA-256, over its DER — the same bytes a TLS peer sees. */
export const certFingerprint = (certPem: Buffer | string): string =>
  createHash('sha256').update(new X509Certificate(certPem).raw).digest('hex')

/** The endpoint shape reach needs, kept structural so tests need no server. */
export type ReachEndpoint = {
  readonly url: string
  readonly kind: string
  readonly host: string
}

/** `https://host:8643/?token=…` → `https://host:8643` */
const withoutQuery = (raw: string): string | null => {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:') return null
    return `${url.protocol}//${url.host}`
  } catch {
    return null
  }
}

export type ReachInput = {
  readonly deviceId: string
  readonly endpoints: readonly ReachEndpoint[]
  readonly certFp: string | null
  readonly relay: boolean
  /** Milliseconds, as every clock in this process speaks; ISO on the wire. */
  readonly at: number
}

/**
 * The card. Tailnet first because there is at most one and it is the address
 * that works off the LAN; everything else direct and verifiable is `lan`.
 *
 * WHICH addresses land in which slot is reach-slots.ts · `reachSlots`, shared
 * with the endpoint list so that what this Mac PRINTS as a trusted name and
 * what the registry's zone will ANSWER are the same set by construction.
 *
 * The LAN list is capped at the registry's own limit rather than sent long and
 * refused whole: a machine that briefly has nine interfaces (a VM bridge, a
 * VPN coming up) would otherwise lose its reach card entirely, and the ninth
 * address is never the one that matters.
 */
export const reachCard = (input: ReachInput): ReachCard => {
  const certFp = input.certFp
  const seen = new Set<string>()
  const usable: { kind: string; host: string; url: string }[] = []
  if (certFp) {
    for (const endpoint of input.endpoints) {
      const url = withoutQuery(endpoint.url)
      if (!url || seen.has(url)) continue
      seen.add(url)
      usable.push({ kind: endpoint.kind, host: endpoint.host, url })
    }
  }
  const slots = reachSlots(usable)
  return {
    deviceId: input.deviceId,
    lan: slots.lan.map((slot) => ({ url: slot.url, certFp: certFp as string })),
    tailnet:
      slots.tailnet === null ? null : { url: slots.tailnet.url, certFp: certFp as string },
    relay: input.relay,
    at: new Date(input.at).toISOString()
  }
}

export const signReach = (account: AccountFile, reach: ReachCard): SignedReach => ({
  reach,
  sig: signWithDevice(account, canonicalJson(reach))
})

/** Two cards are the same publish if everything but the timestamp matches. */
export const sameReach = (a: ReachCard | null, b: ReachCard): boolean =>
  a !== null && canonicalJson({ ...a, at: '' }) === canonicalJson({ ...b, at: '' })

/** `listed`: this computer is filed for the account's others, with no card, having none to give. */
export type PublishOutcome = 'published' | 'listed' | 'unchanged' | 'refused' | 'skipped'

/**
 * HOW LONG THE ZONE REMEMBERS A CARD. The registry's dns-zone.ts answers a
 * device's names only while the card it holds is younger than REACH_TTL_MS;
 * this is that number, and tests/reach.test.ts pins the two to each other.
 */
export const NAME_TTL_MS = 24 * 60 * 60 * 1000

/**
 * HOW OFTEN AN UNCHANGED CARD IS SENT ANYWAY.
 *
 * Found 2026-10-04: the publisher spoke only when something changed, the
 * owner's Mac sat still, and from a day after its last card every one of its
 * names answered NXDOMAIN — a phone on the same Wi-Fi read "Load failed". A
 * quarter of the zone's memory leaves three missed sends before a name dies.
 */
export const REFRESH_EVERY_MS = NAME_TTL_MS / 4

/**
 * The Mac's clock and the registry's are not the same clock. A name is called
 * dead this much before the zone's own deadline, so the phone is never handed
 * a name in the last minutes the Mac believes in and the zone does not.
 */
export const NAME_SKEW_MS = 5 * 60 * 1000

/** Where the publisher stands with the registry, for the phone and the owner. */
export interface PublishState {
  /** When the registry last took a card from this process, epoch ms. */
  readonly acceptedAt: number | null
  /** The registry's last refusal in its own words, until a send succeeds. */
  readonly refused: string | null
}

export type ReachPublisher = {
  /** Publish if there is anything to publish and it has changed — or the zone is about to forget it. */
  readonly publish: (reason: string) => Promise<PublishOutcome>
  /** Publish even if nothing changed — boot, and the reachability toggle. */
  readonly republish: (reason: string) => Promise<PublishOutcome>
  readonly watch: () => () => void
  /** The card the REGISTRY took, not the one this process last built. */
  readonly last: () => ReachCard | null
  /** How long until the next retry, or null when nothing is pending. */
  readonly retryInMs: () => number | null
  /** Where this process stands with the registry right now. */
  readonly state: () => PublishState
}

/** What `/api/reach` adds to the card about the names it lists. */
export interface PublishAnswer {
  readonly at: number | null
  readonly refused: string | null
  /** The zone is still answering these names, as far as this Mac can tell. */
  readonly live: boolean
}

export interface ReachAnswerInput {
  readonly deviceId: string
  readonly lan: ReachCard['lan']
  readonly tailnet: ReachCard['tailnet']
  readonly trusted: readonly string[]
  readonly publish: PublishState
  readonly now: number
}

/**
 * THE CARD THE PHONE GETS, WITH THE NAMES IT CAN ACTUALLY USE.
 *
 * A trusted name is a promise that the zone answers it, and the zone only
 * does while the registry holds a fresh card. So the names are withheld —
 * not merely annotated — when nothing has been accepted within the zone's
 * memory, and the reason travels in `publish` for the sheet to say. The
 * phone that raced a dead name got a negative DNS answer in 4 ms and called
 * it a browser refusal (2026-10-04); a name it never saw cannot be misread.
 *
 * A refusal AFTER a fresh success keeps the names: the zone answers for the
 * rest of its memory whatever the last send said.
 */
export const reachAnswer = (
  input: ReachAnswerInput
): {
  readonly deviceId: string
  readonly lan: ReachCard['lan']
  readonly tailnet: ReachCard['tailnet']
  readonly trusted: readonly string[]
  readonly publish: PublishAnswer
} => {
  const at = input.publish.acceptedAt
  const live = at !== null && input.now - at < NAME_TTL_MS - NAME_SKEW_MS
  return {
    deviceId: input.deviceId,
    lan: input.lan,
    tailnet: input.tailnet,
    trusted: live ? [...input.trusted] : [],
    publish: { at, refused: input.publish.refused, live }
  }
}

export type ReachPublisherDeps = {
  readonly account: () => AccountFile | null
  readonly endpoints: () => readonly ReachEndpoint[]
  readonly certFp: () => string | null
  readonly relay: () => boolean
  readonly workspaces: () => readonly { id: string; name: string }[]
  /**
   * REACH v2.1 — the origins a browser will trust for this Mac right now.
   *
   * EMPTY unless a certificate is actually held (mobile-server · trustedOrigins),
   * because a phone reads this list as "these load without a warning". Absent
   * is the same as empty: a build with no certificate half publishes exactly
   * what it published before names existed.
   */
  readonly trusted?: () => readonly string[]
  /**
   * The relay node lines HELD right now (relay-pass-line.ts · nodes): only
   * while a line is actually up, as `relay` is. Absent is none.
   */
  readonly nodes?: () => readonly ReachNode[]
  readonly register: (
    workspaces: readonly { id: string; name: string }[],
    reach: PublishedReach | undefined,
    trusted: readonly string[]
  ) => Promise<{ ok: boolean; reason?: string; message?: string } | unknown>
  readonly now?: () => number
  /**
   * Called when the registry TOOK a card that differs from the last one it
   * took — the moment a phone should look again, and the only such moment: a
   * refused card has names the zone will not answer, and a refresh of the
   * same card is not news.
   */
  readonly onChanged?: (card: ReachCard) => void
  /** How often the address list is re-read looking for a network change. */
  readonly intervalMs?: number
  readonly setInterval?: (fn: () => void, ms: number) => { unref?: () => void }
  readonly setTimeout?: (fn: () => void, ms: number) => { unref?: () => void }
  readonly clearTimeout?: (handle: unknown) => void
  readonly log?: (message: string) => void
}

export const NETWORK_POLL_MS = 60_000

/**
 * Thirty seconds to five minutes.
 *
 * A refused card is usually one of two things: the registry is restarting, or
 * this build and that one disagree about the shape. The first wants a retry
 * soon; the second wants one that backs off rather than a Mac hammering a
 * deploy with a card it will never accept. Neither wants the old behaviour,
 * which was no retry at all.
 */
export const RETRY_BACKOFF_MS = [30_000, 60_000, 120_000, 300_000] as const

const refusalOf = (result: unknown): string | null => {
  if (typeof result !== 'object' || result === null) return null
  const answer = result as { ok?: unknown; reason?: unknown; message?: unknown }
  if (answer.ok !== false) return null
  const message = typeof answer.message === 'string' ? answer.message : ''
  const reason = typeof answer.reason === 'string' ? answer.reason : 'refused'
  return message ? `${reason}: ${message}` : reason
}

export const createReachPublisher = (deps: ReachPublisherDeps): ReachPublisher => {
  const now = deps.now ?? Date.now
  const log = deps.log ?? ((): void => undefined)
  const later = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms))
  const cancel = deps.clearTimeout ?? ((handle) => clearTimeout(handle as NodeJS.Timeout))
  let last: ReachCard | null = null
  /**
   * The trusted list the REGISTRY took, beside the card it took. It is not in
   * the card and not in the signature, so `sameReach` cannot see it — and a
   * Mac whose first certificate has just arrived would otherwise read
   * "unchanged" and never tell cookrew.dev its names exist.
   */
  let lastTrusted = ''
  let attempt = 0
  let retryHandle: unknown = null
  let retryAt: number | null = null
  /** The last refusal SAID OUT LOUD, so a five-minute loop is not a log flood. */
  let announced: string | null = null
  /** When the registry last took a card, and its standing refusal if any. */
  let acceptedAt: number | null = null
  let refused: string | null = null

  /** The node lines the registry last took, beside the card, as `lastTrusted` is. */
  let lastNodes = ''

  const build = (): { account: AccountFile; card: ReachCard; nodes: readonly ReachNode[] } | null => {
    const account = deps.account()
    // Both refusals are the owner's, and neither is an error worth logging
    // loudly: no account, or reachability switched off in the profile.
    if (!account || !account.workspacesReachable) return null
    const certFp = deps.certFp()
    if (!certFp) return null
    const card = reachCard({
      deviceId: account.deviceId,
      endpoints: deps.endpoints(),
      certFp,
      relay: deps.relay(),
      at: now()
    })
    const nodes = (deps.nodes?.() ?? []).slice(0, REACH_NODES_MAX).map((node) => ({ id: node.id, origin: node.origin }))
    if (card.lan.length === 0 && card.tailnet === null && !card.relay && nodes.length === 0) return null
    return { account, card, nodes }
  }

  /**
   * NO CARD IS NO REASON TO STAY UNLISTED (12-25). A computer with no certificate
   * has no card: `openssl` makes the certificate, and an ordinary Windows PC has
   * none. It was then never filed at all, so no other computer of the account
   * listed it, read it or let it in, while its own line stood. Over the relay it
   * needs no card: it files its name and its workspaces.
   */
  let listedAs = ''
  let listedAt = 0
  const list = async (reason: string, again: boolean): Promise<PublishOutcome> => {
    const account = deps.account()
    if (!account || !account.workspacesReachable) return 'skipped'
    const workspaces = deps.workspaces()
    const key = canonicalJson({ id: account.deviceId, name: account.name, workspaces })
    if (!again && key === listedAs && now() - listedAt <= REFRESH_EVERY_MS) return 'unchanged'
    if (!again && retryHandle !== null) return 'refused'
    let refusal: string | null
    try {
      refusal = refusalOf(await deps.register(workspaces, undefined, []))
    } catch (error) {
      refusal = (error as Error).message || 'network'
    }
    if (refusal !== null) {
      if (announced !== refusal) log(`listing this computer refused (${reason}): ${refusal} — retrying`)
      announced = refusal
      scheduleRetry(reason)
      return 'refused'
    }
    if (listedAs === '') log(`listed for the account's other computers (${reason}), with no direct address: no certificate here`)
    listedAs = key
    listedAt = now()
    attempt = 0
    announced = null
    clearRetry()
    return 'listed'
  }

  const nodesKey = (nodes: readonly ReachNode[]): string => canonicalJson(nodes)

  const clearRetry = (): void => {
    if (retryHandle !== null) cancel(retryHandle)
    retryHandle = null
    retryAt = null
  }

  const scheduleRetry = (reason: string): void => {
    if (retryHandle !== null) return
    const wait = RETRY_BACKOFF_MS[Math.min(attempt, RETRY_BACKOFF_MS.length - 1)]
    attempt += 1
    retryAt = now() + wait
    const handle = later(() => {
      retryHandle = null
      retryAt = null
      void send(`retry after ${reason}`)
    }, wait)
    handle.unref?.()
    retryHandle = handle
  }

  /**
   * One attempt. `last` moves ONLY when the registry took the card — a
   * refusal that updated it would make the next publish read "unchanged" and
   * the desktop would stay unreachable in silence, which is exactly the bug
   * this shape exists to prevent.
   */
  const send = async (reason: string): Promise<PublishOutcome> => {
    const built = build()
    if (!built) return list(reason, true)
    let refusal: string | null = null
    const trusted = deps.trusted?.() ?? []
    try {
      refusal = refusalOf(
        await deps.register(deps.workspaces(), { ...signReach(built.account, built.card), nodes: built.nodes }, trusted)
      )
    } catch (error) {
      refusal = (error as Error).message || 'network'
    }
    if (refusal !== null) {
      // The registry's own sentence, once per distinct sentence.
      if (announced !== refusal) {
        log(`reach refused (${reason}): ${refusal} — retrying`)
        announced = refusal
      }
      refused = refusal
      scheduleRetry(reason)
      return 'refused'
    }
    const changed =
      !sameReach(last, built.card) || trusted.join(' ') !== lastTrusted || nodesKey(built.nodes) !== lastNodes
    last = built.card
    lastTrusted = trusted.join(' ')
    lastNodes = nodesKey(built.nodes)
    acceptedAt = now()
    refused = null
    attempt = 0
    announced = null
    clearRetry()
    log(`reach published (${reason}): ${built.card.lan.length} lan, at ${built.card.at}`)
    if (changed) deps.onChanged?.(built.card)
    return 'published'
  }

  const publish = async (reason: string): Promise<PublishOutcome> => {
    const built = build()
    if (!built) return list(reason, false)
    if (
      sameReach(last, built.card) &&
      (deps.trusted?.() ?? []).join(' ') === lastTrusted &&
      nodesKey(built.nodes) === lastNodes
    ) {
      // Unchanged is not the same as remembered: the zone forgets a card
      // after NAME_TTL_MS, so an unchanged one is re-sent well before that.
      const fresh = acceptedAt !== null && now() - acceptedAt <= REFRESH_EVERY_MS
      if (fresh) return 'unchanged'
      // A refresh that was refused is already on the retry clock; the poll
      // must not add a second, un-backed-off sender beside it.
      if (retryHandle !== null) return 'refused'
      return send(`refresh after ${reason}`)
    }
    return send(reason)
  }

  return {
    publish,
    republish: (reason: string) => send(reason),
    watch: () => {
      const start = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms))
      const handle = start(() => void publish('network change'), deps.intervalMs ?? NETWORK_POLL_MS)
      handle.unref?.()
      return () => {
        clearInterval(handle as unknown as NodeJS.Timeout)
        clearRetry()
      }
    },
    last: () => last,
    retryInMs: () => (retryAt === null ? null : Math.max(0, retryAt - now())),
    state: () => ({ acceptedAt, refused })
  }
}
