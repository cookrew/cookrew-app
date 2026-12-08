import { useEffect, useState } from 'react'
import { cookrew } from '../api'
import type { Guide } from '../../../shared/guide'
import './guide-cards.css'

/**
 * A GUIDE, IN THE HITL BOX (owner 12-08: 「agent可以调起artifacts进HITL box，当用户开始
 * focus到对应的artifact时，边做边用agent cursor提醒」). An agent raises a walk-through
 * (cookrew guide "<title>" "<step>" …); the box holds one card per guide, the first
 * step showing with the agent's cursor beside it. Next moves on, Done closes it, and
 * the agent is told each time — the whole hand-off without a chat round trip.
 */

/** The guides live from the machine. */
export function useGuides(): readonly Guide[] {
  const [list, setList] = useState<readonly Guide[]>([])
  useEffect(() => {
    let alive = true
    const api = cookrew()
    api.guides?.().then((first) => { if (alive) setList(first) }).catch(() => {})
    const off = api.onGuides?.((next) => { if (alive) setList(next) })
    return () => { alive = false; off?.() }
  }, [])
  return list
}

/** The card's face: no hooks, so a test draws it as it is. */
export function GuideCardView({ guide, agent, busy, failed, act }: {
  guide: Guide
  agent?: (name: string) => string
  busy: boolean
  failed: boolean
  act: (id: string, how: 'next' | 'done') => void
}): JSX.Element {
  const color = agent ? agent(guide.agentName) : 'var(--seal, #a8692b)'
  const last = guide.at >= guide.steps.length - 1
  return (
    <section className="zv-guide" role="region" aria-label={`Guide: ${guide.title}`} data-guide={guide.id} style={{ '--g': color } as React.CSSProperties}>
      <header>
        <span className="zv-guide-mark" aria-hidden="true">↳</span>
        <b>{guide.title}</b>
        <span className="zv-guide-count">step {guide.at + 1} of {guide.steps.length}</span>
      </header>
      <p className="zv-guide-step">
        {/* The agent's cursor, parked at the step: this is the "cursor tells you where" half. */}
        <svg className="zv-guide-cursor" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
          <path d="M3 2 L21 11 L12.5 13.5 L9 22 Z" fill="currentColor" />
        </svg>
        <span>{guide.steps[guide.at]}</span>
      </p>
      <footer>
        <span className="zv-guide-who">{guide.agentName} walks you through it</span>
        {failed && <span className="zv-guide-bad">not sent, try again</span>}
        <button type="button" className="zv-guide-done" disabled={busy} onClick={() => act(guide.id, 'done')}>Done</button>
        <button type="button" className="zv-guide-next" disabled={busy} onClick={() => act(guide.id, 'next')}>{last ? 'Finish' : 'Next'}</button>
      </footer>
    </section>
  )
}

export function GuideCards({ agents }: { agents: ReadonlyMap<string, { name: string }> }): JSX.Element | null {
  const guides = useGuides()
  const [busy, setBusy] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  if (guides.length === 0) return null
  const act = (id: string, how: 'next' | 'done'): void => {
    const call = cookrew().guideAct
    if (!call) return
    setBusy(id)
    setFailed(null)
    call(id, how).catch(() => setFailed(id)).finally(() => setBusy(null))
  }
  const colorOf = (name: string): string => {
    const agent = [...agents.values()].find((a) => a.name === name)
    return agent ? `hsl(${hashHue(name)} 72% 45%)` : 'var(--seal, #a8692b)'
  }
  return (
    <div className="zv-guides">
      {guides.map((g) => (
        <GuideCardView key={g.id} guide={g} busy={busy === g.id} failed={failed === g.id} act={act} agent={colorOf} />
      ))}
    </div>
  )
}

function hashHue(name: string): number {
  let h = 0
  for (let i = 0; i < name.length; i += 1) h = (h * 31 + name.charCodeAt(i)) >>> 0
  return [262, 200, 150, 28, 340, 95, 180, 300][h % 8]
}
