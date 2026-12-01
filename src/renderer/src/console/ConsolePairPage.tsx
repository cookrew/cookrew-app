// console.cookrew.dev/pair: the phone's half of New device → A phone (console-pair.ts). A page of its
// own, outside the console's levels: it ends by opening the computer's console page as the QR did.
import { useEffect, useRef, useState } from 'react'
import { browserPairDeps } from '../account-pair-client'
import { machineBaseOf, machineScope } from '../machine-scope'
import { relayAccountMachines } from '../relay-machines'
import type { ConsoleParts } from './console-wiring'
import { canonicalCode, codeFromFragment, PAIR_PAGE_COPY, pairWithCode, type BrowserWho, type PairStage } from './console-pair'

/** Seconds left until `until`, ticking; 0 once it has passed. */
function useSecondsLeft(until: number | undefined): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (until === undefined) return undefined
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [until])
  return until === undefined ? 0 : Math.max(0, Math.ceil((until - now) / 1000))
}

const STEP_LINE: Partial<Record<PairStage['kind'], string>> = {
  checking: PAIR_PAGE_COPY.CHECKING,
  joining: PAIR_PAGE_COPY.JOINING,
  finding: PAIR_PAGE_COPY.FINDING,
  done: PAIR_PAGE_COPY.DONE
}

export function ConsolePairView({ stage, who, code, busy, wait, onCode, onGo, onSignOut }: {
  readonly stage: PairStage | null
  readonly who: BrowserWho | null
  readonly code: string
  readonly busy: boolean
  /** Seconds before the code may be tried again; 0 when it may now. */
  readonly wait: number
  readonly onCode: (code: string) => void
  readonly onGo: () => void
  readonly onSignOut: () => void
}): React.JSX.Element {
  const asking = stage === null || stage.kind === 'problem'
  const problem = stage?.kind === 'problem' ? stage : null
  const shaped = canonicalCode(code) !== null
  const line = stage === null ? undefined : STEP_LINE[stage.kind]
  return (
    <main className="cd-page cd-signin cd-pair">
      <h1 className="cd-mark">{PAIR_PAGE_COPY.HEAD}</h1>
      {who?.status === 'signed-in' && (
        <p className="cd-pair-who">
          {PAIR_PAGE_COPY.AS(who.username)}{' '}
          {asking && (
            <button type="button" className="cd-quiet" disabled={busy} onClick={onSignOut}>
              {PAIR_PAGE_COPY.NOT_YOU}
            </button>
          )}
        </p>
      )}
      {asking && (
        <>
          <p className="cd-lead">{PAIR_PAGE_COPY.LEAD}</p>
          <input
            className="cd-pair-code"
            aria-label={PAIR_PAGE_COPY.CODE}
            aria-invalid={code.trim() !== '' && !shaped}
            placeholder="ABCD-EFGH"
            autoCapitalize="characters"
            autoComplete="one-time-code"
            spellCheck={false}
            maxLength={80}
            value={code}
            onChange={(event) => onCode(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') onGo()
            }}
          />
          {problem && (
            <p className="cd-line cd-pair-problem" role="alert">
              {problem.message}
            </p>
          )}
          <p className="cd-gate-ways">
            <button type="button" className="cd-primary" disabled={busy || !shaped || wait > 0} onClick={onGo}>
              {wait > 0 ? `${PAIR_PAGE_COPY.GO} (${wait})` : PAIR_PAGE_COPY.GO}
            </button>
          </p>
        </>
      )}
      {line && (
        <p className="cd-line" role="status">
          {line}
        </p>
      )}
      {stage?.kind === 'words' && (
        <>
          <p className="cd-lead">{PAIR_PAGE_COPY.WORDS}</p>
          <p className="cd-pair-words" lang="en">
            {stage.words.join(' ')}
          </p>
          <p className="cd-line" role="status">
            {PAIR_PAGE_COPY.WAITING}
          </p>
        </>
      )}
    </main>
  )
}

export function ConsolePairPage({ parts }: { parts: ConsoleParts }): React.JSX.Element {
  const [code, setCode] = useState('')
  const [stage, setStage] = useState<PairStage | null>(null)
  const [who, setWho] = useState<BrowserWho | null>(null)
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const wait = useSecondsLeft(stage?.kind === 'problem' ? stage.waitUntil : undefined)

  /** The kept session, read and renewed: whether this browser is signed in decides the whole path. */
  const readWho = async (): Promise<BrowserWho> => {
    await parts.session.boot().catch(() => undefined)
    const state = parts.session.get()
    const next: BrowserWho = state.status === 'signed-in' ? { status: 'signed-in', username: state.username } : { status: 'signed-out' }
    setWho(next)
    return next
  }

  // A code handed in the address is taken off it at once, as every fragment here is.
  useEffect(() => {
    const handed = codeFromFragment(window.location.hash)
    if (window.location.hash !== '') window.history.replaceState(window.history.state, '', window.location.pathname)
    if (handed !== null) setCode(handed)
    void readWho()
  }, [])

  const go = (): void => {
    if (running.current) return
    running.current = true
    setBusy(true)
    void pairWithCode(
      {
        registry: parts.registry,
        who: readWho,
        freshDevice: parts.freshDevice,
        device: parts.device,
        joined: (held) => {
          parts.session.joined(held)
          setWho({ status: 'signed-in', username: held.username })
        },
        machines: () => relayAccountMachines({ ...machineScope(), machineId: null }),
        machine: (machineId) => {
          const base = machineBaseOf(machineId)
          return base === null ? null : browserPairDeps(base, parts.device, undefined, { explicit: true }).machine
        },
        consoleOrigin: window.location.origin
      },
      code,
      setStage
    ).then((last) => {
      running.current = false
      setBusy(false)
      // The address the QR used to carry: the computer's console page, its connect code in the fragment.
      if (last.kind === 'done') window.location.assign(last.url)
      // A code that cannot work again is cleared, so the next one is typed into an empty field.
      if (last.kind === 'problem' && last.action === 'new-code') setCode('')
    })
  }

  const signOut = (): void => {
    setBusy(true)
    void parts.session
      .signOut()
      .catch(() => undefined)
      .then(async () => {
        await parts.freshDevice().catch(() => undefined)
        await readWho()
        setStage(null)
        setBusy(false)
      })
  }

  return <ConsolePairView stage={stage} who={who} code={code} busy={busy} wait={wait} onCode={setCode} onGo={go} onSignOut={signOut} />
}
