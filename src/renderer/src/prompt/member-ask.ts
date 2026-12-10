import { chatErrorSentence } from '../../../shared/room-chat'
import { roomAsk, type RoomGuest } from '../room-scope-state'

/**
 * THE BOXES OF A ROOM'S MEMBER (room-scope.ts): the prompt box and a card's
 * reply box. Their words are never typed into a terminal. They go to the
 * room's agent as the room's ask, `@agent` named in front unless the words
 * already name it (the room hears an ask only then, shared/room-chat-client.ts
 * · send). A refusal comes back as the room's own sentence, for the box to
 * show with the words put back.
 */

/** Asked, and answered with the refusal's sentence, or null when the room took the words. */
export async function askRoom(room: RoomGuest, words: string): Promise<string | null> {
  try {
    const answer = await room.say(roomAsk(words))
    return answer.ok ? null : chatErrorSentence(answer.error, room.owner)
  } catch {
    return chatErrorSentence('offline', room.owner)
  }
}

/** Asked without waiting (the prompt box clears at once); false when there is nothing to say, and nothing is sent. */
export function askAsMember(room: RoomGuest, words: string, refused: (sentence: string) => void): boolean {
  if (words.trim() === '') return false
  void askRoom(room, words).then((sentence) => {
    if (sentence !== null) refused(sentence)
  })
  return true
}
