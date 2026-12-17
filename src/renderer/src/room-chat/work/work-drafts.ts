/**
 * WHAT ONE PERSON HAS HALF-DONE IN A ROOM, kept for them alone: the words in
 * the box, the line they answer, the lines they picked, and a handoff they had
 * begun. Held per room for the life of the window, so a panel switched, a sheet
 * closed or a submission refused loses none of it; the box's words are also
 * kept on this device across a reload. Never sent anywhere until recorded.
 */

export interface RoomWorkDraft {
  readonly text: string
  readonly replyTo: number | null
  readonly selected: readonly number[]
  readonly handoff: { readonly ids: readonly number[]; readonly instruction: string; readonly agentId: string; readonly expected: string } | null
}

export const EMPTY_DRAFT: RoomWorkDraft = { text: '', replyTo: null, selected: [], handoff: null }

const held = new Map<string, RoomWorkDraft>()
const STORE_PREFIX = 'cookrew.room-work-draft:'

const storage = (): Storage | null => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

export function readDraft(roomKey: string): RoomWorkDraft {
  const kept = held.get(roomKey)
  if (kept !== undefined) return kept
  const text = storage()?.getItem(STORE_PREFIX + roomKey) ?? ''
  return text === '' ? EMPTY_DRAFT : { ...EMPTY_DRAFT, text }
}

export function writeDraft(roomKey: string, draft: RoomWorkDraft): void {
  held.set(roomKey, draft)
  try {
    if (draft.text === '') storage()?.removeItem(STORE_PREFIX + roomKey)
    else storage()?.setItem(STORE_PREFIX + roomKey, draft.text)
  } catch {
    // A full or refused storage keeps the window's copy; nothing more to do.
  }
}

/** Forget every held draft (a test; a sign-out clears storage itself). */
export function forgetDrafts(): void {
  held.clear()
}
