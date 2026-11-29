/**
 * A NOTIFICATION CLICKED (main/notifier.ts · NoteTarget; owner, 2026-11-28):
 * it opens what a tap on that face in the bar opens (BarGroups.tsx), in one
 * step, since the click already said which: the agent's or the artifact's full
 * view, in its own workspace (canvas-ui.ts · jumpToNode switches there first,
 * and tells an artifact from an agent by the card it finds).
 * A reply is read and an artifact seen by that full view, as from the bar.
 *
 * This machine's: a view standing inside another machine is left first, and a
 * card the bar had open closes: neither may stand over where the click goes.
 * Another machine's (remote-notes.ts): into that machine, at the card.
 */

export interface NotedTarget {
  readonly id: string
  readonly workspaceId: string
  /** Another machine's card (main/notifier.ts · NoteTarget). */
  readonly machineId?: string
}

export interface NotedDeps {
  leaveMachine: () => void
  closeCard: () => void
  jump: (workspaceId: string, id: string) => void
  /** Into another machine at its card (remote-notes.ts · openNoticed). */
  openFar: (machineId: string, id: string) => void
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''

/** A well-formed target off the wire, else null. */
export function asNotedTarget(raw: unknown): NotedTarget | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (!isText(r.id) || !isText(r.workspaceId)) return null
  return { id: r.id, workspaceId: r.workspaceId, ...(isText(r.machineId) ? { machineId: r.machineId } : {}) }
}

export function openNoted(raw: unknown, deps: NotedDeps): void {
  const target = asNotedTarget(raw)
  if (!target) return
  // Another machine's: the bar's second tap on its face, which enters that machine over wherever the view stands.
  if (target.machineId) {
    deps.closeCard()
    return deps.openFar(target.machineId, target.id)
  }
  deps.leaveMachine()
  deps.closeCard()
  deps.jump(target.workspaceId, target.id)
}
