/**
 * A PHONE PAIRED WITH THE CODE (owner 2026-11-25, again 2026-11-30): a computer, a phone and a
 * watch all pair with the one eight-character code a Mac shows, in the same dialog.
 *
 * The code joins the phone to the account (registry v2-join.ts, a code minted for a phone). It
 * cannot also carry this Mac's connect code, the key of its sealed sessions: the registry minted
 * the code, the relay carries the claim, and neither may ever hold a key to this Mac's sessions
 * (owner 2026-11-17). So the connect code crosses in a box only the phone can open, and the box
 * is made only after the owner has seen the same six words on both screens:
 *
 *   claim   phone → Mac   the code, its fresh X25519 key P, and c = H(P ‖ r) for a secret r
 *   answer  Mac → phone   the Mac's fresh X25519 key M and a nonce n
 *   reveal  phone → Mac   r; the Mac checks it against c
 *   words   both screens  six words over P, M, n and r, each computed on its own screen
 *   same    the owner, on the Mac: the Mac keeps the phone on the account and seals
 *           the connect code to P under ECDH(M, P)
 *   result  phone → Mac   the box, which only the holder of P's private half opens
 *
 * WHY THE COMMITMENT. Without r, someone in the middle (the relay, or the registry, which saw the
 * code) could pick its own M and n for the phone after seeing P, and try nonces offline until the
 * two or three words a person really reads came out the same. With r committed before M and n are
 * seen and revealed only after, every try is one fixed guess against fresh randomness, and the code
 * allows one claim.
 *
 * Plain WebCrypto, the same in the Mac's main process and in the console (seal2/handshake.ts does
 * its X25519 the same way).
 */
import { fingerprintOfDigest, type KeyFingerprint } from './key-fingerprint'
import { CODE_FRAGMENT } from './pairing-url'
import { concat, fromB64u, fromUtf8, hkdf, sameBytes, sha256, toB64u, u8, utf8, type Bytes } from './seal2/bytes'

export const PHONE_PAIR_LABEL = 'cookrew-phone-pair/1'
const KEY_BYTES = 32
export const PHONE_PAIR_NONCE_BYTES = 16
export const PHONE_PAIR_SECRET_BYTES = 16
const IV_BYTES = 12
/** A box holds a console address and a machine id: well under this. */
const BOX_MAX = 4096

/** The four routes, each a POST, each the only plain call of its kind Sealed Only lets through (seal-marks.ts). */
export const PHONE_PAIR_PATHS = {
  armed: '/api/pair/phone/armed',
  claim: '/api/pair/phone/claim',
  reveal: '/api/pair/phone/reveal',
  result: '/api/pair/phone/result'
} as const

export const isPhonePairPath = (method: string | undefined, pathname: string): boolean =>
  method === 'POST' && (Object.values(PHONE_PAIR_PATHS) as string[]).includes(pathname)

export type ClaimRefusal = 'no-code' | 'wrong' | 'expired' | 'burned' | 'paused' | 'no-device' | 'malformed'

export interface PhoneClaimBody {
  readonly code: string
  /** The phone's X25519 public key, base64url. */
  readonly pub: string
  /** H(label ‖ pub ‖ r), base64url. */
  readonly commit: string
}

export interface PhoneClaimAnswer {
  readonly ok: true
  /** The Mac's X25519 public key for this claim, base64url. */
  readonly mac: string
  readonly nonce: string
  /** The Mac's account device id: the box says the same, and the phone checks both. */
  readonly machine: string
}

export interface PhoneBox {
  readonly iv: string
  readonly ct: string
}

/** What the box holds: the console address the QR used to carry, and the machine it is for. */
export interface PhoneHandoff {
  readonly url: string
  readonly machine: string
}

export type PhoneResult = { readonly state: 'waiting' } | { readonly state: 'refused' } | { readonly state: 'ready'; readonly box: PhoneBox }

export interface X25519Pair {
  readonly privateKey: CryptoKey
  readonly pub: Bytes
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A fresh X25519 key pair; the private half never leaves this process or this page. */
export async function newX25519(): Promise<X25519Pair> {
  const pair = (await crypto.subtle.generateKey({ name: 'X25519' }, false, ['deriveBits'])) as CryptoKeyPair
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)) as Bytes
  if (pub.length !== KEY_BYTES) throw new Error('An X25519 key is 32 bytes')
  return { privateKey: pair.privateKey, pub }
}

export const randomBytesOf = (length: number): Bytes => crypto.getRandomValues(new Uint8Array(length)) as Bytes

export const commitOf = (pub: Uint8Array, secret: Uint8Array): Promise<Bytes> => sha256(utf8(`${PHONE_PAIR_LABEL} commit`), u8(0), pub, secret)

/** True when `secret` is what `commit` was made from, for this key. */
export async function commitHolds(commit: Uint8Array, pub: Uint8Array, secret: Uint8Array): Promise<boolean> {
  if (secret.length !== PHONE_PAIR_SECRET_BYTES || commit.length !== 32) return false
  return sameBytes(await commitOf(pub, secret), commit)
}

export interface WordsInput {
  readonly phone: Uint8Array
  readonly mac: Uint8Array
  readonly nonce: Uint8Array
  readonly secret: Uint8Array
}

const transcriptOf = (input: WordsInput, machine: string): Promise<Bytes> =>
  sha256(utf8(`${PHONE_PAIR_LABEL} transcript`), u8(0), input.phone, input.mac, input.nonce, input.secret, utf8(machine))

/** The six words both screens show: the same on both only when neither key was swapped. */
export async function phonePairWords(input: WordsInput): Promise<KeyFingerprint> {
  if (input.phone.length !== KEY_BYTES || input.mac.length !== KEY_BYTES) throw new Error('An X25519 key is 32 bytes')
  if (input.nonce.length !== PHONE_PAIR_NONCE_BYTES || input.secret.length !== PHONE_PAIR_SECRET_BYTES) throw new Error('Bad words input')
  return fingerprintOfDigest(await sha256(utf8(`${PHONE_PAIR_LABEL} words`), u8(0), input.phone, input.mac, input.nonce, input.secret))
}

/** The box key: ECDH of my private half and their public key, bound to everything both sides saw. Null for a bad key. */
async function boxKey(mine: CryptoKey, theirs: Uint8Array, input: WordsInput, machine: string): Promise<CryptoKey | null> {
  if (theirs.length !== KEY_BYTES) return null
  let shared: Bytes
  try {
    const key = await crypto.subtle.importKey('raw', concat(theirs), { name: 'X25519' }, false, [])
    shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'X25519', public: key }, mine, KEY_BYTES * 8)) as Bytes
  } catch {
    return null
  }
  // A low-order key makes the secret zero: never a key.
  if (!shared.some((byte) => byte !== 0)) return null
  const raw = await hkdf(shared, await transcriptOf(input, machine), `${PHONE_PAIR_LABEL} box`, KEY_BYTES)
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

/** The Mac's side: seal the handoff to the phone's key. Null when the phone's key is no key. */
export async function sealHandoff(mac: CryptoKey, input: WordsInput, handoff: PhoneHandoff): Promise<PhoneBox | null> {
  const key = await boxKey(mac, input.phone, input, handoff.machine)
  if (key === null) return null
  const iv = randomBytesOf(IV_BYTES)
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(PHONE_PAIR_LABEL) }, key, utf8(JSON.stringify(handoff))))
  return { iv: toB64u(iv), ct: toB64u(ct) }
}

/** The phone's side: open the box, or null for any box that does not open to a whole handoff for this machine. */
export async function openHandoff(phone: CryptoKey, input: WordsInput, machine: string, box: unknown): Promise<PhoneHandoff | null> {
  if (!isRecord(box)) return null
  const iv = fromB64u(box.iv)
  const ct = fromB64u(box.ct)
  if (iv === null || ct === null || iv.length !== IV_BYTES || ct.length > BOX_MAX) return null
  const key = await boxKey(phone, input.mac, input, machine)
  if (key === null) return null
  let plain: string | null
  try {
    plain = fromUtf8(new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: utf8(PHONE_PAIR_LABEL) }, key, ct)))
  } catch {
    return null
  }
  try {
    const parsed = JSON.parse(plain ?? 'null') as unknown
    if (!isRecord(parsed) || typeof parsed.url !== 'string' || parsed.machine !== machine) return null
    return { url: parsed.url, machine }
  } catch {
    return null
  }
}

/** The claim's body as the Mac reads it; null for anything else. */
export function readClaimBody(body: unknown): { code: string; pub: Bytes; commit: Bytes } | null {
  if (!isRecord(body) || typeof body.code !== 'string' || body.code.length > 32) return null
  const pub = fromB64u(body.pub)
  const commit = fromB64u(body.commit)
  if (pub === null || pub.length !== KEY_BYTES || commit === null || commit.length !== 32) return null
  return { code: body.code, pub, commit }
}

/** The claim's answer as the phone reads it; null for anything else. */
export function readClaimAnswer(body: unknown): { mac: Bytes; nonce: Bytes; machine: string } | null {
  if (!isRecord(body) || body.ok !== true || typeof body.machine !== 'string' || !/^[0-9a-f-]{36}$/.test(body.machine)) return null
  const mac = fromB64u(body.mac)
  const nonce = fromB64u(body.nonce)
  if (mac === null || mac.length !== KEY_BYTES || nonce === null || nonce.length !== PHONE_PAIR_NONCE_BYTES) return null
  return { mac, nonce, machine: body.machine }
}

/**
 * A handed-off address the phone will go to: on the console's own origin, at that machine's
 * page, with a code in its fragment or none. Anything else is not followed, whatever the box said.
 */
export function handoffAddress(handoff: PhoneHandoff, consoleOrigin: string): string | null {
  let url: URL
  try {
    url = new URL(handoff.url)
  } catch {
    return null
  }
  // No fragment is a Mac with no connect code yet: the phone goes to its page and enters on its pass.
  if (url.origin !== consoleOrigin || url.pathname !== `/d/${handoff.machine}` || url.search !== '') return null
  if (url.hash !== '' && !url.hash.startsWith(`#${CODE_FRAGMENT}=`)) return null
  return url.href
}

/** As a person types the code: one case, no dash or spaces. */
export const plainPairCode = (code: string): string => code.replace(/[\s-]/g, '').toUpperCase()

export { toB64u, fromB64u, sameBytes }
export type { Bytes }
