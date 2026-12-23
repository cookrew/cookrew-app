// The sandbox room's ask is "name: words" a line (room.ts · roomPromptLine),
// split back into its messages, one bubble each (room-chat.ts · roomBubbles).
// The Go twin is native/app/room_lines.go · chatLinesMin.

/** One message as a line of a room ask: "Name: words". */
export function chatLine(name: string, words: string): string {
  return `${name}: ${words.trim()}`
}

