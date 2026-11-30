// console.cookrew.dev/pair: the phone's half of New device → A phone (console-pair.ts). A page of its
// own, outside the console's levels: it ends by opening the computer's console page as the QR did.
import { useEffect, useRef, useState } from 'react'
import { browserPairDeps } from '../account-pair-client'
import { machineBaseOf, machineScope } from '../machine-scope'
import { relayAccountMachines } from '../relay-machines'
import type { ConsoleParts } from './console-wiring'
import { codeFromFragment, PAIR_PAGE_COPY, pairWithCode, type PairStage } from './console-pair'

export function ConsolePairView({ stage, code, busy, onCode, onGo }: {
  readonly stage: PairStage | null
  readonly code: string
  readonly busy: boolean
  readonly onCode: (code: string) => void
  readonly onGo: () => void
}): React.JSX.Element {
  const asking = stage === null || stage.kind === 'problem'
  return (
    <main className="cd-page cd-signin cd-pair">
      <h1 className="cd-mark">{PAIR_PAGE_COPY.HEAD}</h1>
      {asking && (
        <>
          <p className="cd-lead">{PAIR_PAGE_COPY.LEAD}</p>
          <input
            className="cd-pair-code"
            aria-label={PAIR_PAGE_COPY.CODE}
            placeholder="ABCD-EFGH"
            autoCapitalize="characters"
            autoComplete="one-time-code"
            spellCheck={false}
            maxLength={12}
            value={code}
            onChange={(event) => onCode(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') onGo()
            }}
          />
          <button type="button" className="cd-primary" disabled={busy || code.trim().length === 0} onClick={onGo}>
            {PAIR_PAGE_COPY.GO}
          </button>
        </>
      )}
      {stage?.kind === 'joining' && <p className="cd-line" role="status">{PAIR_PAGE_COPY.JOINING}</p>}
      {stage?.kind === 'finding' && <p className="cd-line" role="status">{PAIR_PAGE_COPY.FINDING}</p>}
      {stage?.kind === 'words' && (
        <>
          <p className="cd-lead">{PAIR_PAGE_COPY.WORDS}</p>
          <p className="cd-pair-words" lang="en">
            {stage.words.join(' ')}
          </p>
          <p className="cd-line" role="status">{PAIR_PAGE_COPY.WAITING}</p>
        </>
      )}
      {stage?.kind === 'done' && <p className="cd-line" role="status">{PAIR_PAGE_COPY.DONE}</p>}
      {stage?.kind === 'problem' && (
        <p className="cd-line" role="alert">
          {stage.message}
        </p>
      )}
    </main>
  )
}

export function ConsolePairPage({ parts }: { parts: ConsoleParts }): React.JSX.Element {
  const [code, setCode] = useState('')
  const [stage, setStage] = useState<PairStage | null>(null)
  const running = useRef(false)

  // A code handed in the address is taken off it at once, as every fragment here is.
  useEffect(() => {
    const handed = codeFromFragment(window.location.hash)
    if (window.location.hash !== '') window.history.replaceState(window.history.state, '', window.location.pathname)
    if (handed !== null) setCode(handed)
  }, [])

  const go = (): void => {
    if (running.current) return
    running.current = true
    void pairWithCode(
      {
        registry: parts.registry,
        device: parts.device,
        joined: (held) => parts.session.joined(held),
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
      // The address the QR used to carry: the computer's console page, its connect code in the fragment.
      if (last.kind === 'done') window.location.assign(last.url)
    })
  }

  const busy = stage !== null && stage.kind !== 'problem'
  return <ConsolePairView stage={stage} code={code} busy={busy} onCode={setCode} onGo={go} />
}
