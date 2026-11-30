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
  JOINING: 'Joining your account…',
  FINDING: 'Finding the computer that showed the code…',
  WORDS: 'Check that the computer shows these six words, then press Same words there.',
  WAITING: 'Waiting for the computer…',
  DONE: 'Paired. Opening the computer…',
  BAD_CODE: 'That code is not right, or it ran out. Get a new one on the computer.',
  RATE: 'Too many tries. Wait a minute, then try again.',
  OTHER_ACCOUNT: 'This browser is signed in to another account. Sign out there first, then pair.',
  NO_COMPUTER: 'No computer of your account has this code on offer now. Get a new code on the computer, and keep its dialog open.',
  CLAIM_FAILED: 'The computer did not take this code. Get a new one and try again.',
  REFUSED: 'The computer said the words were not the same, or took this phone off the account. Nothing was paired. Get a new code to try again.',
  TIMED_OUT: 'Nobody answered on the computer. Get a new code to try again.',
  UNREADABLE: 'The computer’s answer could not be opened here. Get a new code to try again.',
  OFFLINE: 'Cookrew could not be reached. Check the connection and try again.'
} as const

export type PairStage =
  | { readonly kind: 'joining' }
  | { readonly kind: 'finding' }
  | { readonly kind: 'words'; readonly words: readonly string[] }
  | { readonly kind: 'done'; readonly url: string }
  | { readonly kind: 'problem'; readonly message: string }

export interface ConsolePairDeps {
  readonly registry: RegistryCall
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
  const plain = plainPairCode(typed)
  return /^[A-Z0-9]{8}$/.test(plain) ? `${plain.slice(0, 4)}-${plain.slice(4)}` : null
}

async function join(deps: ConsolePairDeps, code: string): Promise<string | null> {
  const device = await deps.device()
  const message = `cookrew-join/1 ${code} ${device.id.toLowerCase()}`
  const proof = b64u(await device.sign(new TextEncoder().encode(message)))
  // A phone, whatever this browser called itself when it first signed in: the code is a phone's.
  const answer = await deps.registry('POST', '/v2/join', { code, device: { ...device.payload, kind: 'phone' }, proof })
  const body = isRecord(answer.body) ? answer.body : {}
  if (answer.status === 201 && typeof body.token === 'string' && typeof body.exp === 'number' && typeof body.username === 'string' && body.deviceId === device.id) {
    deps.joined({ token: body.token, exp: body.exp, username: body.username, deviceId: device.id })
    return null
  }
  if (answer.status === 0) return PAIR_PAGE_COPY.OFFLINE
  if (answer.status === 429) return PAIR_PAGE_COPY.RATE
  if (answer.status === 400) return PAIR_PAGE_COPY.OTHER_ACCOUNT
  return PAIR_PAGE_COPY.BAD_CODE
}

/** The computer with a code on offer: online ones only, asked one by one. */
async function armedMachine(deps: ConsolePairDeps): Promise<string | null> {
  const listed = await deps.machines()
  if (!listed.ok) return null
  for (const row of listed.machines.filter((m) => m.online && !m.sandbox)) {
    const http = deps.machine(row.id)
    if (http === null) continue
    const answer = await http.post(PHONE_PAIR_PATHS.armed, {}).catch(() => null)
    if (answer !== null && answer.status === 200 && isRecord(answer.body) && answer.body.armed === true && answer.body.machine === row.id) return row.id
  }
  return null
}

/** The whole ceremony, telling each stage as it comes. Ends in `done` (the address to go to) or `problem`. */
export async function pairWithCode(deps: ConsolePairDeps, typed: string, tell: (stage: PairStage) => void): Promise<PairStage> {
  const end = (stage: PairStage): PairStage => {
    tell(stage)
    return stage
  }
  const code = canonicalCode(typed)
  if (code === null) return end({ kind: 'problem', message: PAIR_PAGE_COPY.BAD_CODE })
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = deps.now ?? Date.now
  try {
    tell({ kind: 'joining' })
    const joinProblem = await join(deps, code)
    if (joinProblem !== null) return end({ kind: 'problem', message: joinProblem })

    tell({ kind: 'finding' })
    const machineId = await armedMachine(deps)
    const http = machineId === null ? null : deps.machine(machineId)
    if (machineId === null || http === null) return end({ kind: 'problem', message: PAIR_PAGE_COPY.NO_COMPUTER })

    const key = await newX25519()
    const secret = randomBytesOf(PHONE_PAIR_SECRET_BYTES)
    const claimed = await http.post(PHONE_PAIR_PATHS.claim, { code, pub: toB64u(key.pub), commit: toB64u(await commitOf(key.pub, secret)) })
    const read = readClaimAnswer(claimed.body)
    if (claimed.status !== 200 || read === null || read.machine !== machineId) return end({ kind: 'problem', message: PAIR_PAGE_COPY.CLAIM_FAILED })
    // The words are shown whatever the reveal is answered: a relay that saw the secret must not get to
    // refuse a pairing whose words it did not like and have the person try again on a fresh claim.
    await http.post(PHONE_PAIR_PATHS.reveal, { secret: toB64u(secret) }).catch(() => null)
    const input = { phone: key.pub, mac: read.mac, nonce: read.nonce, secret }
    tell({ kind: 'words', words: (await phonePairWords(input)).words })

    const until = now() + RESULT_WAIT_MS
    while (now() < until) {
      await sleep(RESULT_POLL_MS)
      const result = await http.post(PHONE_PAIR_PATHS.result, {}).catch(() => null)
      // Signed out under it: "not the same" removes the phone from the account, and its session with it.
      if (result?.status === 401) return end({ kind: 'problem', message: PAIR_PAGE_COPY.REFUSED })
      const body = result !== null && isRecord(result.body) ? result.body : null
      if (body?.state === 'waiting' || body === null) continue
      if (body.state === 'refused') return end({ kind: 'problem', message: PAIR_PAGE_COPY.REFUSED })
      if (body.state !== 'ready') return end({ kind: 'problem', message: PAIR_PAGE_COPY.CLAIM_FAILED })
      const handoff = await openHandoff(key.privateKey, input, machineId, body.box)
      const url = handoff === null ? null : handoffAddress(handoff, deps.consoleOrigin)
      return end(url === null ? { kind: 'problem', message: PAIR_PAGE_COPY.UNREADABLE } : { kind: 'done', url })
    }
    return end({ kind: 'problem', message: PAIR_PAGE_COPY.TIMED_OUT })
  } catch {
    return end({ kind: 'problem', message: PAIR_PAGE_COPY.OFFLINE })
  }
}

/** The code handed in the address (`/pair#ABCD-EFGH`), taken off it at once like every fragment here. */
export const codeFromFragment = (hash: string): string | null => canonicalCode(decodeURIComponent(hash.replace(/^#/, '')))
