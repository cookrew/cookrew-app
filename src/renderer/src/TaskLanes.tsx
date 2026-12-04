// THE BOARD BY TASK (task-lanes.ts): in progress, to do, done. Each task is a
// line, its agent's face and one line of what that agent is doing after it;
// the todos an agent keeps for one prompt hang under that prompt, said once.
import { useEffect, useRef, useState } from 'react'
import { AgentAvatar } from './nodes/AgentAvatar'
import { inkStatusOfRow } from './zoom/ink-status'
import { markTerms, termsOf } from './board-todos'
import { LANES, startsRun, type Lane, type LaneTask, type Lanes } from './task-lanes'
import type { AgentRow } from './agent-rows'
import './task-lanes.css'

const LANE_WORDS: Record<Lane, string> = { doing: 'In progress', todo: 'To do', done: 'Done' }
/** Done tasks listed before "all N done"; the other lanes are what is live, so they list whole. */
const DONE_AT_REST = 6
/** How long a pressed push marks its agent's tasks. */
const FOCUS_MS = 1800

function Marked({ text, terms }: { text: string; terms: readonly string[] }): React.JSX.Element {
  return (
    <>
      {markTerms(text, terms).map((part, i) =>
        part.hit ? (
          <mark key={i} className="ags-mark">
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </>
  )
}

function TaskLine({
  task,
  terms,
  opening,
  focused,
  onOpen,
}: {
  task: LaneTask
  terms: readonly string[]
  opening: boolean
  focused: boolean
  onOpen: (row: AgentRow) => void
}): React.JSX.Element {
  const { row } = task
  return (
    <button
      type="button"
      className={`tl-task ${task.lane} from-${task.source}${opening ? ' opening' : ''}${focused ? ' focus' : ''}`}
      data-tone={task.gist.tone}
      title={`${task.text}\n${row.name}: ${task.gist.text}`}
      onClick={() => onOpen(row)}
    >
      <span className="tl-box" aria-hidden="true" />
      <span className="tl-text">
        {task.source === 'prompt' && <span className="tl-you">YOU</span>}
        <Marked text={task.text} terms={terms} />
      </span>
      <span className="tl-who">
        <AgentAvatar id={row.id} orch={row.orch} status={inkStatusOfRow(row.phase, row.unread)} preset={row.preset} />
        <span className="tl-gist">
          <b>{opening ? `Opening ${row.workspaceName}…` : row.name}</b>
          <span>
            <Marked text={task.gist.text} terms={terms} />
          </span>
        </span>
      </span>
    </button>
  )
}

export function TaskLanes({
  lanes,
  query,
  opening,
  focus = null,
  onOpen,
}: {
  lanes: Lanes
  query: string
  /** The agent the board is travelling to. */
  opening: string | null
  /** An agent whose pushed line was pressed: its tasks are marked a moment, the first scrolled to. */
  focus?: { id: string; seq: number } | null
  onOpen: (row: AgentRow) => void
}): React.JSX.Element {
  const [allDone, setAllDone] = useState(false)
  const [marked, setMarked] = useState<string | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const terms = termsOf(query)
  useEffect(() => {
    if (!focus) return
    setMarked(focus.id)
    if (lanes.done.some((t) => t.row.id === focus.id)) setAllDone(true)
    const t = window.setTimeout(() => setMarked(null), FOCUS_MS)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus])
  useEffect(() => {
    if (marked) root.current?.querySelector('.tl-task.focus')?.scrollIntoView({ block: 'nearest' })
  }, [marked])
  return (
    <div className="tl-lanes" ref={root}>
      {LANES.map((lane) => {
        const tasks = lanes[lane]
        if (tasks.length === 0) return null
        const capped = lane === 'done' && !allDone && terms.length === 0 && tasks.length > DONE_AT_REST
        const shown = capped ? tasks.slice(0, DONE_AT_REST) : tasks
        return (
          <section key={lane} className={`tl-lane ${lane}`} aria-label={LANE_WORDS[lane]}>
            <div className="tl-head" role="presentation">
              <i className={`tl-dot ${lane}`} aria-hidden="true" />
              <span>{LANE_WORDS[lane]}</span>
              <span className="tl-count">{tasks.length}</span>
            </div>
            {shown.map((task, i) => (
              <div key={task.key} className="tl-item">
                {startsRun(shown, i) && (
                  <div className="tl-prompt" title={task.prompt ?? undefined}>
                    <span className="tl-you">YOU</span>
                    <Marked text={task.prompt ?? ''} terms={terms} />
                  </div>
                )}
                <TaskLine task={task} terms={terms} opening={opening === task.row.id} focused={marked === task.row.id} onOpen={onOpen} />
              </div>
            ))}
            {lane === 'done' && terms.length === 0 && tasks.length > DONE_AT_REST && (
              <button type="button" className="tl-more" onClick={() => setAllDone((a) => !a)}>
                {allDone ? 'Fewer' : `All ${tasks.length} done`}
              </button>
            )}
          </section>
        )
      })}
    </div>
  )
}
