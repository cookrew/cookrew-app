import { MachineFrame } from '../zoom/MachineFrame'
import { SHARED_WORDS, sharedMachineView, type SharedAgent, type SharedSandbox } from '../zoom/shared-sandbox'
import type { Pos } from '../zoom/zoom-layout'
import './room-chat.css'

/**
 * SHARED WITH YOU, AT THE DESKTOP'S DEVICES STOP (guest report 2026-12-04):
 * each other account's sandbox this account is a member of, drawn as every
 * machine is (MachineFrame: a laptop frame, the room's workspace, its agents'
 * faces), in the row after the account's own machines. Its name says whose it
 * is and its caption that it is shared with you. Every press (the frame, its
 * workspace, a face) opens the member's view of it (MemberRoomView.tsx); it
 * carries no action of an owner's: no Share, no Remove, no rename, no end.
 */

export interface SharedFrame {
  readonly sandbox: SharedSandbox
  /** Its agents as the room lets a member see them; null until read. */
  readonly agents: readonly SharedAgent[] | null
}

const NO_BIND = (): ((el: HTMLElement | null) => void) => () => undefined

export function SharedSandboxFrames({ sandboxes, places, frame, agentK, onOpen }: {
  readonly sandboxes: readonly SharedFrame[]
  /** Each frame's centre in the devices layer, in order (zoom-layout.ts · machinesAt). */
  readonly places: readonly Pos[]
  readonly frame: { w: number; h: number }
  readonly agentK: number
  readonly onOpen: (deviceId: string) => void
}): React.JSX.Element {
  return (
    <>
      {sandboxes.map(({ sandbox, agents }, i) => {
        const at = places[i]
        if (!at) return null
        const view = sharedMachineView(sandbox, agents)
        const open = (): void => onOpen(sandbox.deviceId)
        return (
          <div key={sandbox.deviceId} className="zv-shared-machine" data-shared="true" style={{ transform: `translate(${at.x - frame.w / 2}px, ${at.y - frame.h / 2}px)` }}>
            <MachineFrame
              machine={view}
              frame={frame}
              agentK={agentK}
              say={null}
              caption={SHARED_WORDS.caption(view.agents)}
              gauge={null}
              bind={NO_BIND}
              onPick={open}
              onOpen={open}
              onOpenWorkspace={open}
            />
          </div>
        )
      })}
    </>
  )
}
