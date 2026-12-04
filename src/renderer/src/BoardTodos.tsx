// THE BOARD'S TODOS (owner 2026-12-04): every agent's own todo list, as the
// agent keeps it, above the agents in the board. Nobody asks for it: an agent
// that plans its work writes the list to its transcript, the main process
// reads it (shared/agent-todos.ts), and it is here. At rest it lists who is
// doing what; searching narrows it to the todos that say the words.
import { useEffect, useMemo, useRef, useState } from 'react'
import { CrIcon } from './icons'
import { InkAvatar } from './zoom/InkAvatar'
import type { InkStatus } from './zoom/ink-status'
import { useRoster } from './agent-registry'
import { useCanvasUi } from './canvas-ui'
import { onTodoPush, useAllTodos } from './todo-store'
import { markTerms, termsOf, todoGroups, type TodoAgent, type TodoGroup } from './board-todos'
import type { TodoItem } from '../../shared/agent-todos'
import './board-todos.css'

/** Agents listed at rest before "N more"; a search lists every one that matched. */
const GROUPS_AT_REST = 3
/** Open items a group lists before "N more". */
const ITEMS_AT_REST = 4
const FLASH_MS = 1400

interface BoardTodosProps {
  query: string
  /** An agent the box was asked to show (a pushed line was pressed). */
  focus: { id: string; seq: number } | null
  onClose: () => void
}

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

function TodoLine({ item, terms }: { item: TodoItem; terms: readonly string[] }): React.JSX.Element {
  const text = item.status === 'in_progress' ? item.active ?? item.text : item.text
  return (
    <li className={`bt-item ${item.status}`} title={item.text}>
      <span className="bt-box" aria-hidden="true">
        {item.status === 'completed' && <CrIcon name="check" />}
      </span>
      <span className="bt-text">
        <Marked text={text} terms={terms} />
      </span>
    </li>
  )
}

const faceOf = (g: TodoGroup): InkStatus => (g.doing ? 'working' : g.done === g.total ? 'done' : 'idle')

function Group({
  group,
  terms,
  flash,
  onOpen,
}: {
  group: TodoGroup
  terms: readonly string[]
  flash: boolean
  onOpen: (agent: TodoAgent) => void
}): React.JSX.Element {
  const [whole, setWhole] = useState(false)
  const searching = terms.length > 0
  const open = group.items.filter((t) => t.status !== 'completed')
  const done = group.items.filter((t) => t.status === 'completed')
  const listed = searching || whole ? open : open.slice(0, ITEMS_AT_REST)
  const hidden = open.length - listed.length
  const doneShown = searching || whole
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (flash) ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [flash])
  return (
    <section className={`bt-group${flash ? ' flash' : ''}`} ref={ref} data-agent={group.agent.id}>
      <button type="button" className="bt-head" onClick={() => onOpen(group.agent)} title={`Open ${group.agent.name}`}>
        <InkAvatar id={group.agent.id} preset={group.agent.preset} size={24} weight="small" status={faceOf(group)} />
        <span className="bt-who">
          <b>{group.agent.name}</b>
          <span>{group.agent.workspaceName}</span>
        </span>
        <span className="bt-count">
          {group.done}/{group.total}
        </span>
        <span className="bt-bar" aria-hidden="true">
          <i style={{ width: `${group.total > 0 ? (group.done / group.total) * 100 : 0}%` }} />
        </span>
      </button>
      <ul className="bt-items">
        {listed.map((item) => (
          <TodoLine key={`${item.id}:${item.text}`} item={item} terms={terms} />
        ))}
        {doneShown && done.map((item) => <TodoLine key={`${item.id}:${item.text}`} item={item} terms={terms} />)}
      </ul>
      {!searching && (hidden > 0 || done.length > 0) && (
        <button type="button" className="bt-more" onClick={() => setWhole((w) => !w)}>
          {whole ? 'Less' : [hidden > 0 ? `${hidden} more` : '', done.length > 0 ? `${done.length} done` : ''].filter(Boolean).join(' · ')}
        </button>
      )}
    </section>
  )
}

export function BoardTodos({ query, focus, onClose }: BoardTodosProps): React.JSX.Element | null {
  const lists = useAllTodos()
  const roster = useRoster()
  const { jumpToNode } = useCanvasUi()
  const [all, setAll] = useState(false)
  const [folded, setFolded] = useState(false)
  const [flashed, setFlashed] = useState<string | null>(null)
  const terms = useMemo(() => termsOf(query), [query])

  const agentOf = useMemo(() => {
    const byId = new Map(roster.map((r) => [r.id, r]))
    return (id: string): TodoAgent | null => {
      const r = byId.get(id)
      return r ? { id, name: r.name, preset: r.preset, workspaceId: r.workspaceId, workspaceName: r.workspaceName } : null
    }
  }, [roster])
  const groups = useMemo(() => todoGroups(lists, agentOf, query), [lists, agentOf, query])

  // A card that pushes while the board is open flashes where it is.
  useEffect(() => onTodoPush((id) => setFlashed(id)), [])
  useEffect(() => {
    if (focus) {
      setFolded(false)
      setAll(true)
      setFlashed(focus.id)
    }
  }, [focus])
  useEffect(() => {
    if (flashed === null) return
    const t = window.setTimeout(() => setFlashed(null), FLASH_MS)
    return () => window.clearTimeout(t)
  }, [flashed])

  if (groups.length === 0) return null
  const searching = terms.length > 0
  const shown = searching || all ? groups : groups.slice(0, GROUPS_AT_REST)
  const open = groups.reduce((n, g) => n + (g.total - g.done), 0)
  const hits = groups.reduce((n, g) => n + g.hits, 0)

  const openAgent = (agent: TodoAgent): void => {
    void jumpToNode(agent.workspaceId, agent.id).then((outcome) => {
      if (outcome !== 'missed') onClose()
    })
  }

  return (
    <div className="bt-panel" aria-label="Todos">
      <button type="button" className="bt-title" aria-expanded={!folded} onClick={() => setFolded((f) => !f)}>
        <CrIcon name="check" />
        <b>TODOS</b>
        <span>
          {searching
            ? `${hits} ${hits === 1 ? 'todo' : 'todos'} · ${groups.length} ${groups.length === 1 ? 'agent' : 'agents'}`
            : `${open} open · ${groups.length} ${groups.length === 1 ? 'agent' : 'agents'}`}
        </span>
        <i className={`bt-caret${folded ? ' folded' : ''}`} aria-hidden="true" />
      </button>
      {!folded && (
        <div className="bt-groups">
          {shown.map((g) => (
            <Group key={g.agent.id} group={g} terms={terms} flash={flashed === g.agent.id} onOpen={openAgent} />
          ))}
          {!searching && groups.length > GROUPS_AT_REST && (
            <button type="button" className="bt-more all" onClick={() => setAll((a) => !a)}>
              {all ? 'Fewer agents' : `All ${groups.length} agents`}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
