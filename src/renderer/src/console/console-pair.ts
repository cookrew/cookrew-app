/**
 * A PHONE PAIRED WITH A CODE, ON THE CONSOLE (console.cookrew.dev/pair; shared/phone-pair.ts says the
 * ceremony). The code a computer showed in New device is typed here:
 *
 *   join     the code joins this browser to the account as a phone the computer is asked to keep
 *            (registry v2-join.ts), signed with this browser's own key; no password is typed here
 *   find     the account's computers are asked which one has a code on offer
 *   claim    that computer is claimed with a fresh key and a committed secret; it answers its key
 *   words    both screens show six words; the owner says on the computer whether they are the same
 *   result   the computer's answer: a box only this page can open, with the address that used to be
 *            the QR (the console page of that computer, its connect code in the fragment)
 *
 * Everything outside the page is injected, so the order is tested without a browser.
 */
import type { AccountMachines } from '../../../shared/zoom-fleet'
import {
  commitOf,
  handoffAddress,
  newX25519,
  openHandoff,
  phonePairWords,
  PHONE_PAIR_PATHS,
  PHONE_PAIR_SECRET_BYTES,
  plainPairCode,
  randomBytesOf,
  readClaimAnswer,
  toB64u
} from '../../../shared/phone-pair'
import type { Http } from '../account-pair-client'
import type { ConsoleDevice } from './device-key'
import type { RegistryCall } from './console-session'

export const PAIR_PAGE_COPY = {
  HEAD: 'Pair this phone',
  LEAD: 'Type the pair code a computer shows in New device → A phone.',
  CODE: 'Pair code',
  GO: 'Pair',
  AS: (username: string): string => `Signed in as @${username} in this browser.`,
  NOT_YOU: 'Sign out',
  SIGNING_OUT: 'Signing out…',
  CHECKING: 'Checking this browser…',
  JOINING: 'Joining your account…',
  FINDING: 'Finding the computer that showed the code…',
  WORDS: 'Check that the computer shows these six words, then press Same words there.',
  WAITING: 'Waiting for the computer…',
  DONE: 'Paired. Opening the computer…',
  SHAPE: 'A pair code is eight letters and digits, like K7QM-3XRA.',
  BAD_CODE: 'Cookrew did not take that code. Check it against the computer: a code works once, for ten minutes. If it was already tried, get a new one there.',
  USED_UP: 'That code is used up now. Get a new one on the computer (New device → A phone) and type it here.',
  WRONG_HERE: 'That is not the code the computer shows. Check it and try again.',
  BURNED: 'Too many wrong codes: the computer dropped this one. Get a new one there.',
  PAUSED: 'The computer is resting after several wrong codes. Wait a minute, then try again.',
  RATE: (seconds: number): string => `Too many tries from this network. Try again in ${seconds} s.`,
  LOCKED: 'Your account needs a new password before a phone can join. Change it on the computer, then get a new code.',
  NO_COMPUTER: 'No computer of your account has a code on offer right now. Get a new code on the computer and keep its New device dialog open.',
  NO_COMPUTER_AS: (username: string): string =>
    `No computer of @${username} has this code on offer. If the code is from another account’s computer, sign out above and press Pair again. Otherwise the code ran out or was used: get a new one and keep the computer’s dialog open.`,
  SESSION_ENDED: 'This browser’s sign-in has ended. Sign out here, then type the code again.',
  REMOVED: 'This phone was signed out or taken off the account while it waited. Nothing was paired. Get a new code to try again.',
  CLAIM_FAILED: 'The computer did not take this code. Get a new one and try again.',
  REFUSED: 'The computer said the words were not the same, or took this phone off the account. Nothing was paired. Get a new code to try again.',
  TIMED_OUT: 'Nobody answered on the computer. Get a new code to try again.',
  UNREADABLE: 'The computer’s answer could not be opened here. Get a new code to try again.',
  OFFLINE: 'Cookrew could not be reached. Check the connection and try again.'
} as const

/** What the page offers beside a problem: try the same code again, sign out first, or wait. */
export type PairAction = 'retry' | 'new-code' | 'sign-out'

export type PairStage =
  | { readonly kind: 'checking' }
  | { readonly kind: 'joining' }
  | { readonly kind: 'finding' }
  | { readonly kind: 'words'; readonly words: readonly string[] }
  | { readonly kind: 'done'; readonly url: string }
  | { readonly kind: 'problem'; readonly message: string; readonly action: PairAction; readonly waitUntil?: number }

export type BrowserWho = { readonly status: 'signed-in'; readonly username: string } | { readonly status: 'signed-out' }

export interface ConsolePairDeps {
  readonly registry: RegistryCall
  /**
   * Who this browser is signed in as, after its kept session was read and renewed. A browser the
   * account already knows is never joined again with a phone's code: the registry refuses a known
   * browser and spends the code doing it (registry v2-accounts.ts · attachDevice).
   */
  readonly who: () => Promise<BrowserWho>
  /**
   * A new key for this browser, before a join: a key the account removed once, or one another
   * account holds, would be refused with the code already spent.
   */
  readonly freshDevice: () => Promise<void>
  readonly device: () => Promise<ConsoleDevice>
  /** Keep the session the join answered with (console-session.ts · joined). */
  readonly joined: (held: { token: string; exp: number; username: string; deviceId: string }) => void
  readonly machines: () => Promise<AccountMachines>
  /** A machine's routes through the relay, with this page's session; null for a machine it cannot reach. */
  readonly machine: (machineId: string) => Http | null
  readonly consoleOrigin: string
  readonly sleep?: (ms: number) => Promise<void>
  readonly now?: () => number
}

/** How often the computer is asked for the owner's answer, and for how long. */
export const RESULT_POLL_MS = 1500
export const RESULT_WAIT_MS = 5 * 60 * 1000

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const b64u = (bytes: ArrayBuffer | Uint8Array): string => toB64u(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))

/** The code as the registry minted it: two blocks of four, dashed (v2-join-codes.ts); the proof signs that form. */
export const canonicalCode = (typed: string): string | null => {
  // A pasted link (console.cookrew.dev/pair#ABCD-EFGH) is its fragment.
  const tail = typed.slice(typed.lastIndexOf('#') + 1)
  let decoded = tail
  try {
    decoded = decodeURIComponent(tail)
  } catch {
    decoded = tail
  }
  const plain = plainPairCode(decoded)
  return /^[A-Z0-9]{8}$/.test(plain) ? `${plain.slice(0, 4)}-${plain.slice(4)}` : null
}

const problem = (message: string, action: PairAction, waitUntil?: number): PairStage => ({ kind: 'problem', message, action, ...(waitUntil === undefined ? {} : { waitUntil }) })
const errorOf = (body: unknown): string => (isRecord(body) && typeof body.error === 'string' ? body.error : '')
/** The registry's join limit is five a minute from one address (v2-join.ts): its refusal names no time, so a minute. */
export const RATE_WAIT_MS = 60_000

async function join(deps: ConsolePairDeps, code: string, now: () => number): Promise<PairStage | null> {
  await deps.freshDevice()
  const device = await deps.device()
  const message = `cookrew-join/1 ${code} ${device.id.toLowerCase()}`
  const proof = b64u(await device.sign(new TextEncoder().encode(message)))
  // A phone, whatever this browser called itself before: the code is a phone's.
  const answer = await deps.registry('POST', '/v2/join', { code, device: { ...device.payload, kind: 'phone' }, proof })
  const body = isRecord(answer.body) ? answer.body : {}
  if (answer.status === 201 && typeof body.token === 'string' && typeof body.exp === 'number' && typeof body.username === 'string' && body.deviceId === device.id) {
    deps.joined({ token: body.token, exp: body.exp, username: body.username, deviceId: device.id })
    return null
  }
  if (answer.status === 0) return problem(PAIR_PAGE_COPY.OFFLINE, 'retry')
  if (answer.status === 429) return problem(PAIR_PAGE_COPY.RATE(RATE_WAIT_MS / 1000), 'retry', now() + RATE_WAIT_MS)
  if (errorOf(answer.body) === 'password_change_required') return problem(PAIR_PAGE_COPY.LOCKED, 'new-code')
  // A typo matches no code and spends nothing; a refusal past the code (the device) spent it. Either way the
  // person can only tell by trying again, so the sentence says both, and a refused device says the code is gone.
  if (answer.status === 400) return problem(PAIR_PAGE_COPY.USED_UP, 'new-code')
  return problem(PAIR_PAGE_COPY.BAD_CODE, 'retry')
}

/** The computer with a code on offer: online ones only, asked one by one. Null: none has one; 'offline': nobody could be asked; 'ended': the session was refused. */
async function armedMachine(deps: ConsolePairDeps): Promise<string | null | 'offline' | 'ended'> {
  const listed = await deps.machines()
  if (!listed.ok) return listed.reason === 'signed-out' || listed.reason === 'refused' ? 'ended' : 'offline'
  for (const row of listed.machines.filter((m) => m.online && !m.sandbox)) {
    const http = deps.machine(row.id)
    if (http === null) continue
    const answer = await http.post(PHONE_PAIR_PATHS.armed, {}).catch(() => null)
    if (answer !== null && answer.status === 200 && isRecord(answer.body) && answer.body.armed === true && answer.body.machine === row.id) return row.id
  }
  return null
}

const errorReason = (body: unknown): string => (isRecord(body) && typeof body.reason === 'string' ? body.reason : '')

/** The computer's refusal of a claim (main/phone-pairing.ts · ClaimRefusal), as what to do next. */
function claimRefusal(reason: string): PairStage {
  if (reason === 'wrong') return problem(PAIR_PAGE_COPY.WRONG_HERE, 'retry')
  if (reason === 'burned') return problem(PAIR_PAGE_COPY.BURNED, 'new-code')
  if (reason === 'paused') return problem(PAIR_PAGE_COPY.PAUSED, 'retry')
  return problem(PAIR_PAGE_COPY.CLAIM_FAILED, 'new-code')
}

/** The whole ceremony, telling each stage as it comes. Ends in `done` (the address to go to) or `problem`. */
export async function pairWithCode(deps: ConsolePairDeps, typed: string, tell: (stage: PairStage) => void): Promise<PairStage> {
  const end = (stage: PairStage): PairStage => {
    tell(stage)
    return stage
  }
  const code = canonicalCode(typed)
  if (code === null) return end(problem(PAIR_PAGE_COPY.SHAPE, 'retry'))
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = deps.now ?? Date.now
  try {
    tell({ kind: 'checking' })
    const who = await deps.who()
    // Signed in already: this browser is a device of its account, and the relay names it to that
    // account's computers. It claims the computer with the code and never spends it at the registry.
    if (who.status === 'signed-out') {
      tell({ kind: 'joining' })
      const refused = await join(deps, code, now)
      if (refused !== null) return end(refused)
    }

    tell({ kind: 'finding' })
    const machineId = await armedMachine(deps)
    if (machineId === 'offline') return end(problem(PAIR_PAGE_COPY.OFFLINE, 'retry'))
    if (machineId === 'ended') return end(problem(PAIR_PAGE_COPY.SESSION_ENDED, 'sign-out'))
    const http = machineId === null ? null : deps.machine(machineId)
    if (machineId === null || http === null) {
      // Signed in, the code was spent nowhere: it stays in the field for a sign-out and a second try.
      return end(who.status === 'signed-in' ? problem(PAIR_PAGE_COPY.NO_COMPUTER_AS(who.username), 'retry') : problem(PAIR_PAGE_COPY.NO_COMPUTER, 'new-code'))
    }

    const key = await newX25519()
    const secret = randomBytesOf(PHONE_PAIR_SECRET_BYTES)
    const claimed = await http.post(PHONE_PAIR_PATHS.claim, { code, pub: toB64u(key.pub), commit: toB64u(await commitOf(key.pub, secret)) })
    const read = readClaimAnswer(claimed.body)
    if (claimed.status !== 200 || read === null || read.machine !== machineId) return end(claimRefusal(errorReason(claimed.body)))
    // The words are shown whatever the reveal is answered: a relay that saw the secret must not get to
    // refuse a pairing whose words it did not like and have the person try again on a fresh claim.
    await http.post(PHONE_PAIR_PATHS.reveal, { secret: toB64u(secret) }).catch(() => null)
    const input = { phone: key.pub, mac: read.mac, nonce: read.nonce, secret }
    tell({ kind: 'words', words: (await phonePairWords(input)).words })

    const until = now() + RESULT_WAIT_MS
    while (now() < until) {
      await sleep(RESULT_POLL_MS)
      const result = await http.post(PHONE_PAIR_PATHS.result, {}).catch(() => null)
      // Signed out under it, or removed from the account: never "not the same", which nobody may have pressed.
      if (result?.status === 401) return end(problem(PAIR_PAGE_COPY.REMOVED, 'new-code'))
      const body = result !== null && isRecord(result.body) ? result.body : null
      if (body?.state === 'waiting' || body === null) continue
      if (body.state === 'refused') return end(problem(PAIR_PAGE_COPY.REFUSED, 'new-code'))
      if (body.state !== 'ready') return end(problem(PAIR_PAGE_COPY.CLAIM_FAILED, 'new-code'))
      const handoff = await openHandoff(key.privateKey, input, machineId, body.box)
      const url = handoff === null ? null : handoffAddress(handoff, deps.consoleOrigin)
      return end(url === null ? problem(PAIR_PAGE_COPY.UNREADABLE, 'new-code') : { kind: 'done', url })
    }
    return end(problem(PAIR_PAGE_COPY.TIMED_OUT, 'new-code'))
  } catch {
    return end(problem(PAIR_PAGE_COPY.OFFLINE, 'retry'))
  }
}

/** The code handed in the address (`/pair#ABCD-EFGH`), taken off it at once like every fragment here. */
export const codeFromFragment = (hash: string): string | null => canonicalCode(hash)
