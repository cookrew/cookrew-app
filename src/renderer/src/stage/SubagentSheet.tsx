import { useState } from 'react'
import { InkAvatar } from '../zoom/InkAvatar'
import type { InkStatus } from '../zoom/ink-status'
import { useStream } from '../stream/use-stream'
import { TranscriptRow } from '../TranscriptRow'
import { useTitleMode } from '../checkpoint-sync'
import { subagentStreamId, workflowAgentRef, type SubagentInfo, type WorkflowInfo } from '../../../shared/subagents'
import { ageWords, tokenWords } from './deck-words'

const FACE: Record<SubagentInfo['state'], InkStatus> = { running: 'working', done: 'done', failed: 'failed' }
const WORD: Record<SubagentInfo['state'], string> = { running: 'running', done: 'returned', failed: 'failed' }

/**
 * A SUBAGENT'S CARD IN THE DECK (stage/deck.ts): its parent's name over its
 * own, and its transcript, read-only. The head says whose it is and the crumb
 * goes back to the parent; the box below still talks to the parent, since a
 * subagent takes no words but its brief.
 */
export function SubagentHead({ info, parentName, preset = 'claude', nth, of, now, onParent }: { info: SubagentInfo; parentName: string; /** Its parent's harness: a Codex child wears Codex's face. */ preset?: string; nth: number; of: number; now: number; onParent?: () => void }): React.JSX.Element {
  return (
    <header className="zv-fv-head cr-sub-head">
      <span className="zv-fv-ink" aria-hidden="true">
        <InkAvatar id={`sub:${info.id}`} preset={preset} status={FACE[info.state]} weight="large" />
      </span>
      <span className="zv-fv-who">
        {onParent ? (
          <button type="button" className="cr-sub-crumb" onClick={onParent} title={`Back to ${parentName}`}>
            {parentName} › {info.workflow ? 'workflow' : 'subagent'} {nth}/{of}
          </button>
        ) : (
          <span className="cr-sub-crumb">
            {parentName} › {info.workflow ? 'workflow' : 'subagent'} {nth}/{of}
          </span>
        )}
        <b title={info.description}>{info.type}</b>
        <small>
          <span className={`zv-fv-state sub-${info.state}`}>{info.workflow && info.state === 'done' ? 'finished' : WORD[info.state]}</span>
          {info.workflow && <span>{info.workflow.agents.length} agents</span>}
          <span>{ageWords(now - info.startedAt)}</span>
          {info.tokens > 0 && <span>↓{tokenWords(info.tokens)}</span>}
          <span>read-only</span>
        </small>
      </span>
    </header>
  )
}

export function SubagentSheet({ parent, parentName, preset, info, nth, of, now, onParent }: { parent: string; parentName: string; preset?: string; info: SubagentInfo; nth: number; of: number; now: number; onParent: () => void }): React.JSX.Element {
  return (
    <>
      <SubagentHead info={info} parentName={parentName} preset={preset} nth={nth} of={of} now={now} onParent={onParent} />
      <div className="zv-fv-body cr-sub-body">
        {info.workflow ? (
          <WorkflowRun parent={parent} parentName={parentName} runId={info.id} description={info.description} run={info.workflow} running={info.state === 'running'} />
        ) : (
          <SubagentTranscript streamId={subagentStreamId(parent, info.id)} running={info.state === 'running'} parentName={parentName} />
        )}
      </div>
    </>
  )
}

/**
 * A WORKFLOW RUN'S CARD (/deep-research and friends): its phases as a strip,
 * the current one marked; then its agents grouped by phase, each with its
 * state and newest action. A tap on an agent opens its own transcript in
 * place, read-only; ‹ goes back to the run.
 */
function WorkflowRun({ parent, parentName, runId, description, run, running }: { parent: string; parentName: string; runId: string; description: string; run: WorkflowInfo; running: boolean }): React.JSX.Element {
  const [open, setOpen] = useState<string | null>(null)
  const agent = open ? run.agents.find((a) => a.id === open) : undefined
  if (agent) {
    return (
      <div className="cr-wf-agent">
        <button type="button" className="cr-wf-back" onClick={() => setOpen(null)}>
          ‹ {agent.phase ? `${agent.phase} · ` : ''}{agent.label}
        </button>
        <SubagentTranscript key={agent.id} streamId={subagentStreamId(parent, workflowAgentRef(runId, agent.id))} running={agent.state === 'running'} parentName={parentName} />
      </div>
    )
  }
  const phases = run.phases.length > 0 ? run.phases : [...new Set(run.agents.map((a) => a.phase).filter(Boolean))]
  const nowAt = run.phase ? phases.indexOf(run.phase) : -1
  return (
    <div className="cr-sub-scroll cr-wf">
      <p className="cr-wf-what">{description}</p>
      <ol className="cr-wf-phases">
        {phases.map((ph, i) => (
          <li key={ph} className={i < nowAt || (!running && i <= nowAt) ? 'past' : i === nowAt ? 'now' : ''}>
            {ph}
          </li>
        ))}
      </ol>
      {phases.map((ph) => {
        const here = run.agents.filter((a) => a.phase === ph)
        if (here.length === 0) return null
        return (
          <section key={ph} className="cr-wf-group">
            <h4>
              {ph} <small>{here.filter((a) => a.state === 'done').length}/{here.length}</small>
            </h4>
            {here.map((a) => (
              <button type="button" key={a.id} className={`cr-wf-row ${a.state}`} onClick={() => setOpen(a.id)} title="Open its transcript">
                <i className={`cr-wf-dot ${a.state}`} aria-hidden="true" />
                <b>{a.label}</b>
                <span>{a.latest}</span>
                {a.tokens > 0 && <small>↓{tokenWords(a.tokens)}</small>}
              </button>
            ))}
          </section>
        )
      })}
      <p className="cr-sub-foot">{running ? `Still running. Read-only: the box below talks to ${parentName}.` : `It handed its result back to ${parentName}.`}</p>
    </div>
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
