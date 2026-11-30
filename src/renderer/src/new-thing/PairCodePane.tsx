// THE CODE, AND WHAT COMES AFTER IT, in the New device dialog itself (pair-code.ts): the same
// pane for a computer, a phone and a watch. A phone and a watch then show six words here and on
// the device; a computer just joins.
import { useCallback, useEffect, useRef, useState } from 'react'
import { cookrew } from '../api'
import { timeLeft, watchClaimed } from '../watch-code'
import { WatchSealWords } from '../WatchSealWords'
import { dashedCode, PAIR_COPY, type PairKind } from './pair-code'

const POLL_MS = 1500

export interface PhoneWords {
  readonly deviceId: string
  /** The relay's name for the device that claimed; null when it gave none. */
  readonly name: string | null
  readonly words: readonly string[]
}

type After = { readonly kind: 'waiting' } | { readonly kind: 'phone-words'; readonly row: PhoneWords } | { readonly kind: 'done'; readonly line: string } | { readonly kind: 'problem'; readonly line: string }

/** What the pane draws, apart from any polling: tested as markup. */
export function PairCodeView({ kind, code, left, after, busy, onSame, onNotSame, onAgain, onClose }: {
  readonly kind: PairKind
  readonly code: string
  /** "4:59"; null once the code ran out. */
  readonly left: string | null
  readonly after: After
  readonly busy: boolean
  readonly onSame: (row: PhoneWords) => void
  readonly onNotSame: (row: PhoneWords) => void
  readonly onAgain: () => void
  readonly onClose: () => void
}): React.JSX.Element {
  const finished = after.kind === 'done' || after.kind === 'problem'
  return (
    <div className="cr-ws-new cr-new-sheet cr-pair-pane" data-pair={kind}>
      <h2 className="cr-ws-new-head">{PAIR_COPY.HEAD[kind].toUpperCase()}</h2>
      {after.kind === 'waiting' && left !== null && (
        <>
          <p className="cr-ws-say">{PAIR_COPY.WHERE[kind]}</p>
          <p className="cr-pair-code" aria-label="Pair code">
            {dashedCode(code)}
          </p>
          <p className="cr-pair-left">
            {PAIR_COPY.LEFT(left)} · {PAIR_COPY.WAITING[kind]}
          </p>
        </>
      )}
      {after.kind === 'waiting' && left === null && <p className="cr-ws-say refused">{PAIR_COPY.EXPIRED}</p>}
      {after.kind === 'phone-words' && (
        <section className="cr-pair-words" aria-label="Compare the phone's words">
          <p className="cr-ws-say">
            {PAIR_COPY.WORDS}
            {after.row.name && <> {PAIR_COPY.WORDS_FROM(after.row.name)}</>}
          </p>
          <p className="cr-pair-word-list" lang="en">
            {after.row.words.join(' ')}
          </p>
          <p className="cr-pair-left">{PAIR_COPY.WORDS_NOTE}</p>
        </section>
      )}
      {after.kind === 'done' && <p className="cr-ws-say">{after.line}</p>}
      {after.kind === 'problem' && (
        <p className="cr-ws-say refused" role="alert">
          {after.line}
        </p>
      )}
      <div className="cr-ws-new-foot">
        {after.kind === 'phone-words' ? (
          <>
            <button type="button" className="cr-ws-cancel" disabled={busy} onClick={() => onNotSame(after.row)}>
              {PAIR_COPY.NOT_SAME}
            </button>
            <button type="button" className="cr-ws-create" disabled={busy} onClick={() => onSame(after.row)}>
              {PAIR_COPY.SAME}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="cr-ws-cancel" onClick={onClose}>
              {finished ? PAIR_COPY.DONE : 'CANCEL'}
            </button>
            {(left === null || after.kind === 'problem') && (
              <button type="button" className="cr-ws-create" onClick={onAgain}>
                {PAIR_COPY.AGAIN}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function useLeft(expiresAt: number): string | null {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [expiresAt])
  return timeLeft(expiresAt, now)
}

/** Polls the right thing for the kind, and answers the phone's words. */
export function PairCodePane({ kind, code, expiresAt, seen, onAgain, onClose }: {
  readonly kind: PairKind
  readonly code: string
  readonly expiresAt: number
  /** A watch's claims when the code was minted: a later count is the watch arriving. */
  readonly seen: number
  readonly onAgain: () => void
  readonly onClose: () => void
}): React.JSX.Element {
  const api = cookrew()
  const left = useLeft(expiresAt)
  const [after, setAfter] = useState<After>({ kind: 'waiting' })
  const [busy, setBusy] = useState(false)
  // The account's desktops when the code was shown: a new one is the computer arriving.
  const known = useRef<ReadonlySet<string> | null>(null)
  const watching = after.kind === 'waiting' && left !== null

  const poll = useCallback(async (): Promise<void> => {
    if (kind === 'phone') {
      const row = await api.phonePairWaiting?.()
      if (row) setAfter({ kind: 'phone-words', row })
      return
    }
    if (kind === 'watch') {
      const state = await api.watchState?.()
      if (state && watchClaimed(state, seen, expiresAt, Date.now())) setAfter({ kind: 'done', line: PAIR_COPY.WATCH_PAIRED })
      return
    }
    const profile = await api.accountProfile?.()
    if (!profile?.ok) return
    const desktops = profile.value.devices.filter((device) => device.kind === 'desktop')
    if (known.current === null) {
      known.current = new Set(desktops.map((device) => device.id))
      return
    }
    const joined = desktops.find((device) => !known.current?.has(device.id))
    if (joined) setAfter({ kind: 'done', line: PAIR_COPY.JOINED(joined.name) })
  }, [api, kind, seen, expiresAt])

  useEffect(() => {
    if (!watching) return undefined
    void poll().catch(() => undefined)
    const timer = setInterval(() => void poll().catch(() => undefined), POLL_MS)
    return () => clearInterval(timer)
  }, [watching, poll])

  // Closing the dialog drops a phone's claim nobody answered: its words are not left waiting.
  useEffect(() => () => void api.phonePairClear?.().catch(() => undefined), [api])

  const answer = (row: PhoneWords, same: boolean): void => {
    setBusy(true)
    void (api.phonePairAnswer?.(row.deviceId, same) ?? Promise.resolve({ ok: false }))
      .then((said) => setAfter(!same ? { kind: 'problem', line: PAIR_COPY.PHONE_DROPPED } : said.ok ? { kind: 'done', line: PAIR_COPY.PHONE_PAIRED } : { kind: 'problem', line: PAIR_COPY.KEEP_FAILED }))
      .catch(() => setAfter({ kind: 'problem', line: PAIR_COPY.KEEP_FAILED }))
      .finally(() => setBusy(false))
  }

  return (
    <>
      <PairCodeView kind={kind} code={code} left={left} after={after} busy={busy} onSame={(row) => answer(row, true)} onNotSame={(row) => answer(row, false)} onAgain={onAgain} onClose={onClose} />
      {/* A watch's words, as before: compared once it has claimed (WatchSealWords.tsx). */}
      {kind === 'watch' && after.kind === 'done' && <WatchSealWords />}
    </>
  )
}
