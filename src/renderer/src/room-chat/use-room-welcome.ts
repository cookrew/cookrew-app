import { useCallback, useState } from 'react'
import { markWelcomeSeen, welcomeSeen, WELCOME_SEEN_KEY } from '../../../shared/room-welcome'

/**
 * IS THIS ROOM'S WELCOME STILL TO BE SHOWN on this page (shared/room-welcome.ts):
 * read once from the page's own storage; `dismiss` remembers the Room there.
 * A page that keeps nothing shows it again next time, never fails for it.
 */

const read = (): string | null => {
  try {
    return window.localStorage.getItem(WELCOME_SEEN_KEY)
  } catch {
    return null
  }
}

export function useRoomWelcome(roomId: string | null): { shown: boolean; dismiss: () => void } {
  // The Room may be known only after a read (the console's selection): asked for the id it is now.
  const [gone, setGone] = useState<string | null>(null)
  const [stored] = useState(read)
  const dismiss = useCallback(() => {
    if (roomId === null) return
    try {
      window.localStorage.setItem(WELCOME_SEEN_KEY, markWelcomeSeen(read(), roomId))
    } catch {
      // Not kept: it is gone for this visit all the same.
    }
    setGone(roomId)
  }, [roomId])
  return { shown: roomId !== null && gone !== roomId && !welcomeSeen(stored, roomId), dismiss }
}
