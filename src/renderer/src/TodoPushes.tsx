// WHAT THE AGENTS PUSH TO THE TOP RIGHT (owner 2026-12-04). While the board is
// closed, its box counts the todos still open, and each change an agent makes
// to its list drops one line under the box: who, what (+3 todos, doing …,
// done …) and how far along. The line folds back into the box after a few
// seconds; pressing it opens the board on that agent's list. Nothing is asked
// of the agent: it is the list it keeps anyway.
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { InkAvatar } from './zoom/InkAvatar'
import { useRoster } from './agent-registry'
import { onTodoPush, useAllTodos } from './todo-store'
import { pushWords, todoTotals, type TodoPush } from './board-todos'
import type { WorkspaceState } from '../../shared/model'
import './board-todos.css'

/** How long a line stays under the box, unless a pointer rests on it. */
export const PUSH_SHOWN_MS = 6000
/** How long it takes to fold back into the box. */
const PUSH_FOLD_MS = 320
/** Lines shown at once; an older one folds early to make room. */
const PUSH_MAX = 3

interface Pushed {
  readonly key: number
  readonly terminalId: string
  readonly push: TodoPush
  readonly leaving: boolean
}

const RING_R = 5.5
const RING_C = 2 * Math.PI * RING_R

/** The count on the closed box: open todos, the ring how far along they are. */
export const TodoChip = memo(function TodoChip({ bump }: { bump: number }): React.JSX.Element | null {
  const lists = useAllTodos()
  const t = todoTotals(lists)
  if (t.open === 0) return null
  const done = t.total > 0 ? t.done / t.total : 0
  return (
    <span
      key={bump}
      className={`cr-board-todos${bump > 0 ? ' bump' : ''}`}
      title={`${t.open} ${t.open === 1 ? 'todo' : 'todos'} open across ${t.agents} ${t.agents === 1 ? 'agent' : 'agents'}`}
    >
      <svg viewBox="0 0 14 14" aria-hidden="true">
        <circle cx="7" cy="7" r={RING_R} className="track" />
        <circle cx="7" cy="7" r={RING_R} className="fill" strokeDasharray={`${RING_C * done} ${RING_C}`} />
      </svg>
      {t.open}
    </span>
  )
})

interface TodoPushesProps {
  /** The box: the lines hang under the bar it sits in. */
  anchor: React.RefObject<HTMLElement | null>
  workspace: WorkspaceState | null
  /** The board is open: it shows the change itself, so no line drops. */
  boardOpen: boolean
  onPick: (terminalId: string) => void
  /** A line folded back into the box. */
  onFold: () => void
}

export function TodoPushes({ anchor, workspace, boardOpen, onPick, onFold }: TodoPushesProps): React.JSX.Element | null {
  const [lines, setLines] = useState<readonly Pushed[]>([])
  const seq = useRef(0)
  const open = useRef(boardOpen)
  open.current = boardOpen

  useEffect(
    () =>
      onTodoPush((terminalId, push) => {
        if (open.current) return
        seq.current += 1
        const line: Pushed = { key: seq.current, terminalId, push, leaving: false }
        setLines((now) => {
          // One line per agent: its newest news replaces the older.
          const rest = now.filter((l) => l.terminalId !== terminalId)
          // Newest first: past the stack's size, the oldest fold early.
          const kept = rest.map((l, i) => (i >= PUSH_MAX - 1 ? { ...l, leaving: true } : l))
          return [line, ...kept]
        })
      }),
    [],
  )

  // Opening the board takes every line: the board shows the lists themselves.
  useEffect(() => {
    if (boardOpen) setLines([])
  }, [boardOpen])

  const fold = (key: number): void => setLines((now) => now.map((l) => (l.key === key ? { ...l, leaving: true } : l)))
  const drop = (key: number): void => {
    setLines((now) => now.filter((l) => l.key !== key))
    onFold()
  }

  if (lines.length === 0 || boardOpen) return null
  return <PushStack anchor={anchor} workspace={workspace} lines={lines} onPick={onPick} onExpire={fold} onGone={drop} />
}

/** Mounted only while a line shows, so the roster is read only then. */
function PushStack({
  anchor,
  workspace,
  lines,
  onPick,
  onExpire,
  onGone,
}: {
  anchor: React.RefObject<HTMLElement | null>
  workspace: WorkspaceState | null
  lines: readonly Pushed[]
  onPick: (terminalId: string) => void
  onExpire: (key: number) => void
  onGone: (key: number) => void
}): React.JSX.Element | null {
  const roster = useRoster()
  const [top, setTop] = useState<number | null>(null)
  const [held, setHeld] = useState(false)

  useEffect(() => {
    const place = (): void => {
      const bar = anchor.current?.closest('.cr-header') ?? anchor.current
      if (bar) setTop(Math.round(bar.getBoundingClientRect().bottom) + 6)
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [anchor])

  const who = useMemo(() => {
    const names = new Map<string, { name: string; preset: string; where: string }>()
    for (const n of workspace?.nodes ?? []) {
      if (n.kind === 'terminal') names.set(n.id, { name: n.name, preset: n.preset, where: workspace?.name ?? '' })
    }
    for (const r of roster) names.set(r.id, { name: r.name, preset: r.preset, where: r.workspaceName })
    return names
  }, [roster, workspace])

  if (top === null) return null
  return createPortal(
    <div
      className="cr-todo-pushes"
      style={{ top }}
      // Held only by a pointer that MOVES over it: a line that drops under a
      // resting pointer (the engine's own hover check sends a still move) would
      // otherwise never fold.
      onPointerMove={(e) => {
        if (e.movementX !== 0 || e.movementY !== 0) setHeld(true)
      }}
      onPointerLeave={() => setHeld(false)}
      aria-live="polite"
    >
      {lines.map((line) => (
        <PushLine
          key={line.key}
          line={line}
          agent={who.get(line.terminalId) ?? null}
          held={held}
          onPick={() => onPick(line.terminalId)}
          onExpire={() => onExpire(line.key)}
          onGone={() => onGone(line.key)}
        />
      ))}
    </div>,
    document.body,
  )
}

function PushLine({
  line,
  agent,
  held,
  onPick,
  onExpire,
  onGone,
}: {
  line: Pushed
  agent: { name: string; preset: string; where: string } | null
  held: boolean
  onPick: () => void
  onExpire: () => void
  onGone: () => void
}): React.JSX.Element {
  const { push, leaving } = line
  // Its clock stops while a pointer rests on the stack, and starts over after.
  useEffect(() => {
    if (held || leaving) return
    const t = window.setTimeout(onExpire, PUSH_SHOWN_MS)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [held, leaving])
  useEffect(() => {
    if (!leaving) return
    const t = window.setTimeout(onGone, PUSH_FOLD_MS)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaving])

  const words = pushWords(push)
  const status = push.kind === 'all-done' ? 'done' : push.kind === 'started' || push.next ? 'working' : 'idle'
  return (
    <button type="button" className={`cr-todo-push ${push.kind}${leaving ? ' leaving' : ''}`} onClick={onPick}>
      <InkAvatar id={line.terminalId} preset={agent?.preset ?? ''} size={26} weight="small" status={status} />
      <span className="ctp-body">
        <span className="ctp-head">
          <b>{agent?.name ?? 'An agent'}</b>
          {agent?.where && <span className="ctp-where">{agent.where}</span>}
          <span className="ctp-count">
            {push.done}/{push.total}
          </span>
        </span>
        <span className="ctp-line">
          <span className={`ctp-mark ${push.kind}`}>{words.mark}</span>
          <span className="ctp-text">{words.text}</span>
        </span>
        {push.next && (
          <span className="ctp-line next">
            <span className="ctp-mark started">next</span>
            <span className="ctp-text">{push.next.active ?? push.next.text}</span>
          </span>
        )}
      </span>
      <span className="ctp-bar" aria-hidden="true">
        <i style={{ width: `${push.total > 0 ? (push.done / push.total) * 100 : 0}%` }} />
      </span>
    </button>
  )
}
