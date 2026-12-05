import { useEffect, useMemo, useRef, useState } from 'react'
import { nameFromPrompt } from '../../../shared/agent-name'
import { lastHarness, rememberHarness, SHELL_PRESET } from '../prompt/harness-pref'
import { promptPlaceholder } from '../prompt/prompt-words'
import { PROMPT_MAX } from '../new-agent-call'
import { relayMachines } from '../relay-machine-call'
import type { CanvasPromptPlace } from '../zoom/DevicesCanvas'
import type { RemoteMachineAnswer } from '../../../shared/remote-machine-calls'
import './console-prompt.css'

/**
 * THE PROMPT'S BOX ON THE CONSOLE'S DEVICES LEVEL (owner 2026-12-05: the
 * console's Devices works as the desktop's, whose devices stop has the bar and,
 * under it, the box: "New agent in Cookrew Dev…"). The desktop's box makes an
 * agent in its machine's active workspace (prompt/GlobalPrompt.tsx · makeAgent).
 * The console has no machine in scope, so the box names where: the workspace of
 * the agent last stood on, else the first one drawn, and a chip to choose
 * another. The harness chip offers that machine's own presets, the one last
 * used first (harness-pref.ts). Enter makes the agent there with the words as
 * its first task (new-agent-call.ts, through the page's relay line); the level
 * stays, and its face lands on that machine's screen at the next read.
 *
 * Its own chunk, with the canvas's: the console's first load carries none of it.
 */

export interface PromptSpot {
  readonly key: string
  readonly machine: string
  readonly machineName: string
  readonly workspace: string
  readonly workspaceName: string
}

/** Every workspace the box can make an agent in: each machine's, as its screen draws them. */
export function promptSpots(machines: CanvasPromptPlace['machines']): PromptSpot[] {
  return machines.flatMap((m) =>
    m.view.marks.map((ws) => ({ key: `${m.view.id}|${ws.id}`, machine: m.view.id, machineName: m.view.name, workspace: ws.id, workspaceName: ws.name }))
  )
}

/** Where a workspace's name says too little: the same name on more than one machine. */
export function nameTwice(spots: readonly PromptSpot[], spot: PromptSpot): boolean {
  return spots.some((one) => one.machine !== spot.machine && one.workspaceName === spot.workspaceName)
}

/** Where a new agent goes: the chosen one while it is drawn, else the last agent's workspace, else the first drawn. */
export function spotOf(spots: readonly PromptSpot[], chosen: string | null, near: CanvasPromptPlace['near']): PromptSpot | null {
  const nearKey = near ? `${near.machine}|${near.workspace}` : null
  return spots.find((s) => s.key === chosen) ?? spots.find((s) => s.key === nearKey) ?? spots[0] ?? null
}

/** What a make said, in one line: done, or why not. */
export function madeLine(answer: RemoteMachineAnswer, spot: PromptSpot): { text: string; bad: boolean } {
  if (answer.status === 200) return { text: `New agent started in ${spot.workspaceName} on ${spot.machineName}.`, bad: false }
  // Nothing came back: the ask may never have left, or its answer was lost on the way. Said so, never "try again":
  // a second send could start a second agent on the same task.
  if (answer.status === 0) return { text: `No answer from ${spot.machineName}: the agent may not have started. Look on its screen before sending again.`, bad: true }
  const body = 'body' in answer ? answer.body : null
  const said = typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string' ? (body as { error: string }).error.slice(0, 200) : null
  return { text: said ? `${spot.machineName} did not start it: ${said}` : `${spot.machineName} did not start it. Try again.`, bad: true }
}

type Menu = 'harness' | 'where' | null

/** How long a machine's preset list is kept: the canvas draws twice as its chunk lands, and a pick moves the box. */
const PRESETS_KEPT_MS = 60_000
const presetsHeld = new Map<string, { readonly at: number; readonly names: Promise<string[]> }>()

/** A machine's presets, asked once a minute at most. */
export function presetsOf(machine: string, ask: (machine: string) => Promise<string[]>, now: number = Date.now()): Promise<string[]> {
  const held = presetsHeld.get(machine)
  if (held && now - held.at < PRESETS_KEPT_MS) return held.names
  const names = ask(machine).catch(() => [])
  presetsHeld.set(machine, { at: now, names })
  // An empty answer (a machine that did not say) is not kept: the next box asks again.
  void names.then((got) => {
    if (got.length === 0 && presetsHeld.get(machine)?.names === names) presetsHeld.delete(machine)
  })
  return names
}

export default function ConsolePrompt({ machines, near, narrow, fold }: CanvasPromptPlace): React.JSX.Element {
  const spots = useMemo(() => promptSpots(machines), [machines])
  const [chosen, setChosen] = useState<string | null>(null)
  const [words, setWords] = useState('')
  const typed = useRef(false)
  typed.current = words.trim().length > 0
  // A card stood on moves the box to its workspace, as the desktop's box follows the agent in sight;
  // never once the person chose where (chosen wins: spotOf), or while the box has words: they were
  // written for the place it showed, and a card popped after typing does not move them.
  const [heldNear, setHeldNear] = useState(near)
  useEffect(() => {
    if (!typed.current) setHeldNear(near)
  }, [near])
  const spot = spotOf(spots, chosen, heldNear)
  const machine = spot?.machine ?? null

  // THAT MACHINE'S harnesses, never the last one's: cleared at every change of machine, asked again
  // a few seconds after an answer with none (a machine still being opened through the relay).
  const [offered, setOffered] = useState<readonly string[]>([])
  const [harness, setHarness] = useState<{ readonly machine: string; readonly name: string } | null>(null)
  const [askAgain, setAskAgain] = useState(0)
  useEffect(() => {
    setOffered([])
    if (machine === null) return undefined
    let live = true
    let again: ReturnType<typeof setTimeout> | null = null
    void presetsOf(machine, async (id) => (await relayMachines()).presetsOf(id)).then((names) => {
      if (!live) return
      const harnesses = names.filter((name) => name !== SHELL_PRESET)
      setOffered(harnesses)
      setHarness((was) => {
        if (harnesses.length === 0) return null
        const keep = was !== null && harnesses.includes(was.name) ? was.name : lastHarness(harnesses)
        return { machine, name: keep }
      })
      if (harnesses.length === 0) again = setTimeout(() => setAskAgain((n) => n + 1), 5000)
    })
    return () => {
      live = false
      if (again) clearTimeout(again)
    }
  }, [machine, askAgain])
  const harnessName = harness !== null && harness.machine === machine ? harness.name : null

  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null)
  const [menu, setMenu] = useState<Menu>(null)
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)

  // A menu closes on a press anywhere else, and on Esc.
  useEffect(() => {
    if (menu === null) return undefined
    const away = (e: Event): void => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setMenu(null)
    }
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', away, true)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', away, true)
    }
  }, [menu])

  // What it said fades after a while; a refusal stays until the next send.
  useEffect(() => {
    if (!said || said.bad) return undefined
    const timer = setTimeout(() => setSaid(null), 6000)
    return () => clearTimeout(timer)
  }, [said])

  const ready = spot !== null && harnessName !== null && words.trim().length > 0 && !busy
  const send = async (): Promise<void> => {
    if (!ready || spot === null || harnessName === null) return
    const preset = harnessName
    const prompt = words.trim()
    setBusy(true)
    setSaid(null)
    const answer = await relayMachines()
      .then((line) => line.newAgent(spot.machine, spot.workspace, { name: nameFromPrompt(prompt), preset, prompt }))
      .catch((): RemoteMachineAnswer => ({ status: 0, body: null }))
    const line = madeLine(answer, spot)
    if (!line.bad) {
      setWords('')
      rememberHarness(preset)
    }
    setSaid(line)
    setBusy(false)
  }

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter') {
      e.preventDefault()
      void send()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      if (words.trim()) input.current?.blur()
      else fold()
    }
  }

  // The machine is named where the workspace's name alone would not say it: a phone hides it on the chip,
  // and the same workspace may stand on two machines (a repo on the Mac and on a sandbox).
  const where = spot === null ? null : narrow || nameTwice(spots, spot) ? `${spot.workspaceName} on ${spot.machineName}` : spot.workspaceName
  const placeholder = where === null ? 'No machine to start an agent on yet' : promptPlaceholder({ agent: null, stop: 'devices', workspace: where, item: null })
  return (
    <div className="dc-prompt" data-narrow={narrow || undefined} ref={box}>
      {said && (
        <p className={`dcp-said${said.bad ? ' bad' : ''}`} role={said.bad ? 'alert' : 'status'}>
          {said.text}
        </p>
      )}
      <div className="dcp-box" role="group" aria-label="New agent">
        <span className="dcp-face" aria-hidden="true" />
        <span className="dcp-menu-at">
          <button type="button" className="dcp-chip" aria-haspopup="menu" aria-expanded={menu === 'harness'} disabled={offered.length === 0} onClick={() => setMenu((was) => (was === 'harness' ? null : 'harness'))}>
            <span aria-hidden="true">＋</span> {harnessName ?? '…'} <span aria-hidden="true">▾</span>
          </button>
          {menu === 'harness' && (
            <div className="dcp-menu" role="menu" aria-label="Harness">
              {offered.map((name) => (
                <button
                  key={name}
                  type="button"
                  role="menuitemradio"
                  aria-checked={name === harnessName}
                  onClick={() => {
                    if (machine !== null) setHarness({ machine, name })
                    setMenu(null)
                    input.current?.focus()
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
          )}
        </span>
        {spots.length > 1 && spot && (
          <span className="dcp-menu-at">
            <button type="button" className="dcp-chip dcp-where" aria-haspopup="menu" aria-expanded={menu === 'where'} title={`${spot.workspaceName} · ${spot.machineName}`} onClick={() => setMenu((was) => (was === 'where' ? null : 'where'))}>
              <span className="dcp-where-ws">{spot.workspaceName}</span>
              {!narrow && <span className="dcp-where-m"> · {spot.machineName}</span>} <span aria-hidden="true">▾</span>
            </button>
            {menu === 'where' && (
              <div className="dcp-menu" role="menu" aria-label="Where">
                {spots.map((one) => (
                  <button
                    key={one.key}
                    type="button"
                    role="menuitemradio"
                    aria-checked={one.key === spot.key}
                    onClick={() => {
                      setChosen(one.key)
                      setMenu(null)
                      input.current?.focus()
                    }}
                  >
                    {one.workspaceName}
                    <small> · {one.machineName}</small>
                  </button>
                ))}
              </div>
            )}
          </span>
        )}
        <input
          ref={input}
          className="dcp-words"
          type="text"
          value={words}
          maxLength={PROMPT_MAX}
          placeholder={placeholder}
          aria-label={placeholder}
          disabled={spot === null}
          onChange={(e) => setWords(e.target.value)}
          onKeyDown={onKey}
        />
        <button type="button" className="dcp-send" aria-label="Send" title="Send" disabled={!ready} aria-busy={busy || undefined} onClick={() => void send()}>
          →
        </button>
      </div>
    </div>
  )
}
