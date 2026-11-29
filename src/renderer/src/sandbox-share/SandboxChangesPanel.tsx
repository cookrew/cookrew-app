import { useEffect, useState } from 'react'
import type { ShareApplyAnswer, ShareReview } from '../../../shared/sandbox-share'
import { useSheetEscape } from '../workspace-sheet'
import { refusalOf, SHARE_COPY, type ShareApi } from './share-client'
import './sandbox-share.css'

/**
 * CHANGES FROM A SANDBOX, REVIEWED (2026-11-29): the files with + and −, the
 * diff as plain text (React escapes it: nothing in it is ever markup), Apply
 * and Close. What is applied is what main holds for this review id, never
 * anything this window sends back.
 */

export interface SandboxChangesPanelProps {
  readonly api: ShareApi
  readonly workspaceId: string
  readonly device: { readonly id: string; readonly name: string }
  readonly onClose: () => void
}

type Loaded = { readonly kind: 'loading' } | { readonly kind: 'refused'; readonly why: string } | { readonly kind: 'ready'; readonly review: ShareReview }

const count = (value: number | null, sign: string): string => (value === null ? 'bin' : `${sign}${value}`)

function applyWords(result: ShareApplyAnswer): string {
  if (result.ok) return `Applied to ${result.files} file${result.files === 1 ? '' : 's'}${result.how === '3way' ? ', merged with your changes' : ''}. Nothing was committed: review it in git.`
  return result.why
}

/** The files and the diff, as text: React escapes every character of it. */
export function ChangesBody({ review }: { readonly review: ShareReview }): React.JSX.Element {
  return (
    <>
      {review.baseChanged && <p className="cr-ws-say quiet">Your files changed since the share: they apply only if they merge cleanly with yours.</p>}
      <ul className="cr-share-files">
        {review.files.map((file) => (
          <li key={file.path}>
            <span className="cr-share-path">{file.path}</span>
            <span className="cr-share-adds">{count(file.adds, '+')}</span>
            <span className="cr-share-dels">{count(file.dels, '−')}</span>
          </li>
        ))}
      </ul>
      <pre className="cr-share-diff">{review.text}</pre>
      {review.cut && <p className="cr-ws-say quiet">The diff is cut short here; Apply applies all of it.</p>}
    </>
  )
}

export function SandboxChangesPanel({ api, workspaceId, device, onClose }: SandboxChangesPanelProps): React.JSX.Element {
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' })
  const [applying, setApplying] = useState(false)
  const [result, setResult] = useState<ShareApplyAnswer | null>(null)
  useSheetEscape(onClose)

  useEffect(() => {
    let live = true
    api.sharePatch(workspaceId, device.id).then(
      (answer) => {
        if (!live) return
        setLoaded(answer.ok && 'reviewId' in answer ? { kind: 'ready', review: answer } : { kind: 'refused', why: refusalOf(answer) })
      },
      () => live && setLoaded({ kind: 'refused', why: SHARE_COPY.failed })
    )
    return () => {
      live = false
    }
  }, [api, workspaceId, device.id])

  const apply = (): void => {
    if (loaded.kind !== 'ready' || applying) return
    setApplying(true)
    api
      .shareApply(workspaceId, device.id, loaded.review.reviewId)
      .then((answer) => setResult('reason' in answer ? { ok: false, why: refusalOf(answer) } : answer), () => setResult({ ok: false, why: SHARE_COPY.failed }))
      .finally(() => setApplying(false))
  }

  return (
    <div className="cr-ws-new cr-share-changes" role="dialog" aria-label={`Changes from ${device.name}`}>
      <div className="cr-ws-new-head">CHANGES FROM {device.name.toUpperCase()}</div>
      {loaded.kind === 'loading' && <p className="cr-ws-say quiet">Asking the sandbox…</p>}
      {loaded.kind === 'refused' && <p className="cr-ws-say refused" role="alert">{loaded.why}</p>}
      {loaded.kind === 'ready' && <ChangesBody review={loaded.review} />}
      {result && (
        <p className={`cr-ws-say${result.ok ? '' : ' refused'}`} role="status">
          {applyWords(result)}
        </p>
      )}
      {result && !result.ok && result.conflicts && result.conflicts.length > 0 && (
        <ul className="cr-ws-lines">
          {result.conflicts.map((file) => (
            <li key={file}>{file}</li>
          ))}
        </ul>
      )}
      <div className="cr-ws-new-foot">
        <button type="button" className="cr-ws-cancel" autoFocus onClick={onClose}>
          {SHARE_COPY.close}
        </button>
        <button type="button" className="cr-ws-create" disabled={loaded.kind !== 'ready' || applying || result?.ok === true} onClick={apply}>
          {applying ? 'APPLYING…' : 'APPLY'}
        </button>
      </div>
    </div>
  )
}
