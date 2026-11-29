import { InkAvatar } from '../zoom/InkAvatar'
import type { InkStatus } from '../zoom/ink-status'
import { useStream } from '../stream/use-stream'
import { TranscriptRow } from '../TranscriptRow'
import { useTitleMode } from '../checkpoint-sync'
import { subagentStreamId, type SubagentInfo } from '../../../shared/subagents'
import { ageWords, tokenWords } from './deck-words'

const FACE: Record<SubagentInfo['state'], InkStatus> = { running: 'working', done: 'done', failed: 'failed' }
const WORD: Record<SubagentInfo['state'], string> = { running: 'running', done: 'returned', failed: 'failed' }

/**
 * A SUBAGENT'S CARD IN THE DECK (stage/deck.ts): its parent's name over its
 * own, and its transcript, read-only. The head says whose it is and the crumb
 * goes back to the parent; the box below still talks to the parent, since a
 * subagent takes no words but its brief.
 */
export function SubagentHead({ info, parentName, nth, of, now, onParent }: { info: SubagentInfo; parentName: string; nth: number; of: number; now: number; onParent?: () => void }): React.JSX.Element {
  return (
    <header className="zv-fv-head cr-sub-head">
      <span className="zv-fv-ink" aria-hidden="true">
        <InkAvatar id={`sub:${info.id}`} preset="claude" status={FACE[info.state]} weight="large" />
      </span>
      <span className="zv-fv-who">
        {onParent ? (
          <button type="button" className="cr-sub-crumb" onClick={onParent} title={`Back to ${parentName}`}>
            {parentName} › subagent {nth}/{of}
          </button>
        ) : (
          <span className="cr-sub-crumb">
            {parentName} › subagent {nth}/{of}
          </span>
        )}
        <b title={info.description}>{info.type}</b>
        <small>
          <span className={`zv-fv-state sub-${info.state}`}>{WORD[info.state]}</span>
          <span>{ageWords(now - info.startedAt)}</span>
          {info.tokens > 0 && <span>↓{tokenWords(info.tokens)}</span>}
          <span>read-only</span>
        </small>
      </span>
    </header>
  )
}

export function SubagentSheet({ parent, parentName, info, nth, of, now, onParent }: { parent: string; parentName: string; info: SubagentInfo; nth: number; of: number; now: number; onParent: () => void }): React.JSX.Element {
  return (
    <>
      <SubagentHead info={info} parentName={parentName} nth={nth} of={of} now={now} onParent={onParent} />
      <div className="zv-fv-body cr-sub-body">
        <SubagentTranscript streamId={subagentStreamId(parent, info.id)} running={info.state === 'running'} parentName={parentName} />
      </div>
    </>
  )
}

/**
 * Its transcript is one exchange (the brief, then its work and its answer),
 * so it is the stream's tail drawn by the chat view's own row
 * (TranscriptRow): the same folding, the same paper, nothing to page.
 */
function SubagentTranscript({ streamId, running, parentName }: { streamId: string; running: boolean; parentName: string }): React.JSX.Element {
  const stream = useStream(streamId)
  const [titleMode] = useTitleMode()
  const block = stream.tail?.block ?? null
  return (
    <div className="lod-overlay cr-sub-overlay">
      <div className="popout-main look-chat look-records">
        <div className="ctx-transcript cr-sub-scroll">
          {block ? (
            <TranscriptRow id={1} block={block} active={false} placeholderHeight={undefined} titleMode={titleMode} translated={null} last />
          ) : (
            <div className="cr-stage-wait">Reading its transcript…</div>
          )}
          <p className="cr-sub-foot">{running ? `Still working. Read-only: the box below talks to ${parentName}.` : `It handed its answer back to ${parentName}.`}</p>
        </div>
      </div>
    </div>
  )
}
