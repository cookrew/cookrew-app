// ONE PAIR CODE FOR EVERY DEVICE (owner 2026-11-25, again 2026-11-30): a computer, a phone and a
// watch are each paired with the account's eight-character code, shown in the New device dialog.
// The words and the minting live here, apart from the panes, so they are tested without a window.
import type { CookrewApi } from '../api'
import { inviteRefusal } from '../watch-code'

export type PairKind = 'computer' | 'phone' | 'watch'

export const PAIR_COPY = {
  PRIMARY: 'SHOW A PAIR CODE',
  META: 'With a pair code',
  WHERE: {
    computer: 'On the new computer, open Cookrew, choose Join with a code, and type it.',
    phone: 'On the phone, open console.cookrew.dev/pair and type it.',
    watch: 'On the watch, open Cookrew and type it.'
  },
  HEAD: { computer: 'Pair a computer', phone: 'Pair a phone', watch: 'Pair a watch' },
  CONSEQUENCE: {
    computer: 'Shows a one-time pair code for the other computer. It joins your account and reaches your other computers.',
    phone: 'Shows a one-time pair code for the phone. It joins your account and opens this computer from anywhere, end to end, once you see the same six words on both.',
    watch: 'Shows a one-time pair code for the watch. It joins your account and works your agents from anywhere.'
  },
  PASSWORD: 'Account password',
  WAITING: { computer: 'Waiting for the computer…', phone: 'Waiting for the phone…', watch: 'Waiting for the watch…' },
  WORDS: 'The phone shows six words. Are they these?',
  WORDS_FROM: (name: string): string => `Claimed by ${name}.`,
  WORDS_NOTE: 'Only say same if the phone in your hand shows exactly these words. Other words, or none at all, mean someone else took the code: press Not the same.',
  SAME: 'SAME WORDS ON THE PHONE',
  NOT_SAME: 'NOT THE SAME',
  DONE: 'DONE',
  AGAIN: 'GET A NEW CODE',
  EXPIRED: 'That code ran out.',
  LEFT: (left: string): string => `${left} left · works once`,
  JOINED: (name: string): string => `${name} joined your account.`,
  PHONE_PAIRED: 'The phone is paired. It opens this computer now.',
  PHONE_DROPPED: 'Not the same: nothing was handed over. Get a new code to try again.',
  PHONE_DROPPED_JOINED: (name: string): string => `Not the same: nothing was handed over. But “${name}” joined your account with the code. If it is not yours, remove it now.`,
  REMOVE: 'REMOVE IT',
  REMOVING: 'REMOVING…',
  REMOVED: (name: string): string => `“${name}” was removed from your account.`,
  REMOVE_FAILED: 'It could not be removed here. Remove it in Account → Devices.',
  KEEP_FAILED: 'The phone could not be kept. Get a new code and try again.',
  WATCH_PAIRED: 'The watch is paired.'
} as const

/** "ABCD-EFGH" for every code, whatever spacing the registry sent. */
export const dashedCode = (code: string): string => {
  const plain = code.replace(/[\s-]/g, '').toUpperCase()
  return plain.length === 8 ? `${plain.slice(0, 4)}-${plain.slice(4)}` : plain
}

export type Minted =
  | { readonly ok: true; readonly code: string; readonly expiresAt: number; readonly seen: number }
  | { readonly ok: false; readonly message: string }

type MintApi = Pick<CookrewApi, 'accountJoinCode' | 'phonePairInvite' | 'watchInvite'>

/** The account's code for this kind of device, under the password typed (or none for a passwordless account). */
export async function mintPairCode(api: Partial<MintApi>, kind: PairKind, password: string): Promise<Minted> {
  try {
    if (kind === 'computer') {
      const result = await (api.accountJoinCode?.(password) ?? Promise.reject(new Error('not here')))
      return result.ok ? { ok: true, code: result.value.code, expiresAt: result.value.expiresAt, seen: 0 } : { ok: false, message: inviteRefusal(result.reason, result.message) }
    }
    if (kind === 'phone') {
      const result = await (api.phonePairInvite?.(password) ?? Promise.reject(new Error('not here')))
      return result.ok ? { ok: true, code: result.code, expiresAt: result.expiresAt, seen: 0 } : { ok: false, message: inviteRefusal(result.reason, result.message) }
    }
    const result = await (api.watchInvite?.(password) ?? Promise.reject(new Error('not here')))
    return result.ok ? { ok: true, code: result.code, expiresAt: result.expiresAt, seen: result.claims } : { ok: false, message: inviteRefusal(result.reason, result.message) }
  } catch {
    return { ok: false, message: inviteRefusal('unknown') }
  }
}
