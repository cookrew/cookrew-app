/**
 * A NOTIFICATION CLICKED (main/notifier.ts · NoteTarget; owner, 2026-11-28):
 * it opens what a tap on that face in the bar opens (BarGroups.tsx), in one
 * step, since the click already said which: the agent's or the artifact's full
 * view, in its own workspace (canvas-ui.ts · jumpToNode switches there first,
 * and tells an artifact from an agent by the card it finds).
 * A reply is read and an artifact seen by that full view, as from the bar.
 *
 * The notification is this machine's, so a view standing inside another
 * machine is left first, and a card the bar had open closes: neither may
 * stand over where the click goes.
 */

export interface NotedTarget {
  readonly id: string
  readonly workspaceId: string
}

export interface NotedDeps {
  leaveMachine: () => void
  closeCard: () => void
  jump: (workspaceId: string, id: string) => void
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''

/** A well-formed target off the wire, else null. */
export function asNotedTarget(raw: unknown): NotedTarget | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (!isText(r.id) || !isText(r.workspaceId)) return null
  return { id: r.id, workspaceId: r.workspaceId }
}

export function openNoted(raw: unknown, deps: NotedDeps): void {
  const target = asNotedTarget(raw)
  if (!target) return
  deps.leaveMachine()
  deps.closeCard()
  deps.jump(target.workspaceId, target.id)
}
