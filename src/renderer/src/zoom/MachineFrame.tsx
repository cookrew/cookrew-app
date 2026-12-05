import { memo } from 'react'
import { DevicesAgents } from './DevicesAgents'
import { LOCAL_MACHINE, type PickSpot } from './agent-keys'
import type { Bind } from './page-parts'
import type { MachineView } from './zoom-model'

/**
 * EVERY MACHINE ON THE DEVICES STOP, THIS ONE TOO (owner 2026-11-11, screenshot
 * 5: every device in this one form; 2026-11-28: every device drawn and worked
 * as the desktop's own "this device", on the desktop and on the console). One
 * frame, one base, its name, what it holds and its gauges under it, and on its
 * screen its own workspaces' agents at the workspace card's face size
 * (DevicesAgents.tsx).
 *
 * The same presses on every machine, wherever it is drawn:
 *   the frame, its screen between the faces, its name under it
 *                        into that machine, at its workspaces
 *   a workspace's name   into that workspace, at its agents
 *   a face               that agent's card pops (`onPick`); the same face again
 *                        is the agent's full view (the caller says how)
 * One that cannot be read has a blank screen and says the one thing to do
 * (`say`, machine-why.ts) on it.
 */

export interface MachineFrameProps {
  machine: MachineView
  /** This machine's frame in the devices layer's units: every machine is drawn the same size. */
  frame: { w: number; h: number }
  /** A workspace card's px in the frame's units: its faces as big on screen as on the workspaces stop (DevicesAgents.tsx). */
  agentK: number
  /** What stands in the way of reading it, as the one thing to do; null when its screen lights. */
  say: string | null
  /** Under its name: what it holds, or where it stands (machine-view.ts · deviceCaption). */
  caption: string
  /** Its gauges, one line under its name (MachineGauges.tsx · MachineGaugeLine). */
  gauge: React.ReactNode
  action?: React.ReactNode
  /** False: it cannot be gone into from here (the console's offline or outdated machine); its frame is no control. */
  openable?: boolean
  /** The agent the keys stand on, when it is on this machine (agent-keys.ts · pickKey). */
  picked?: string | null
  /** A face pressed: that agent's card pops from it. */
  onPick?: (spot: PickSpot, face: HTMLElement) => void
  /**
   * The desktop's own machine: the painter places its frame (`machine`) and
   * hands its screen over to the workspace tiles on the way in (`localAgents`,
   * zoom-frame.ts · AGENTS_ONLY). Every other machine sits still in the row.
   */
  local?: boolean
  bind: Bind
  onOpen: () => void
  onOpenWorkspace: (workspaceId: string) => void
}

export const MachineFrame = memo(function MachineFrame({ machine, frame, agentK, say, caption, gauge, action, openable = true, picked = null, onPick, local = false, bind, onOpen, onOpenWorkspace }: MachineFrameProps): React.JSX.Element {
  const lit = say === null
  const screen = lit ? (
    <DevicesAgents machine={local ? LOCAL_MACHINE : machine.id} name={machine.name} marks={machine.marks} frame={frame} k={agentK} picked={picked} onPick={onPick} onOpenWorkspace={onOpenWorkspace} />
  ) : (
    // Clamped inside the frame (zoom.css · .zv-om-say-text): a long reason never spills onto the name below; the whole of it on hover.
    <p className="zv-om-say zv-om-blank" title={say}>
      <span className="zv-om-say-text">{say}</span>
    </p>
  )
  return (
    // A press anywhere on it that is no face and no workspace's name (the bezel, the screen between
    // the faces, its name under it) reaches here: into the machine, as this desktop's own frame has always gone.
    <div
      ref={bind(local ? 'machine' : `machinecard:${machine.id}`)}
      className={`zv-machine${local ? '' : ' zv-other'}${machine.online ? '' : ' off'}`}
      data-read={lit}
      data-openable={openable || undefined}
      style={{ width: frame.w, height: frame.h }}
      onClick={openable ? onOpen : undefined}
    >
      <button type="button" className="zv-machine-open" aria-label={lit ? `Open ${machine.name}` : `${machine.name}: ${say}`} title={lit ? undefined : (say ?? undefined)} disabled={!openable} />
      {local ? (
        <div className="zv-local-agents" ref={bind('localAgents')}>
          {screen}
        </div>
      ) : (
        screen
      )}
      <span className="zv-machine-deck" />
      <span className="zv-machine-label">
        <b>{machine.name}</b>
        <small>{caption}</small>
        {gauge}
        {action}
      </span>
    </div>
  )
})
