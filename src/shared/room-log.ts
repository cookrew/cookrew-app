// The sandbox room's ask is "name: words" a line (room.ts · roomPromptLine),
// split back into its messages, one bubble each (room-chat.ts · roomBubbles).
// The Go twin is native/app/room_lines.go · chatLinesMin.

/** One message as a line of a room ask: "Name: words". */
export function chatLine(name: string, words: string): string {
  return `${name}: ${words.trim()}`
}

/** One message of such a prompt, split back out of it. */
export interface ChatLineOf {
  readonly name: string
  readonly text: string
}

/**
 * A prompt of "Name: words" lines back into its messages. Names are matched
 * longest first; a line that names no one continues the message above it.
 * Null when the first line names no one, or it holds fewer than `min` messages.
 */
export function chatLinesOf(text: string, names: readonly string[], min = 2): ChatLineOf[] | null {
  const sorted = [...names].sort((a, b) => b.length - a.length)
  const out: { name: string; text: string }[] = []
  for (const line of text.split('\n')) {
    const who = sorted.find((n) => n !== '' && line.startsWith(`${n}: `))
    if (who !== undefined) out.push({ name: who, text: line.slice(who.length + 2) })
    else if (out.length === 0) return null
    else out[out.length - 1] = { ...out[out.length - 1], text: `${out[out.length - 1].text}\n${line}` }
  }
  return out.length < min ? null : out
}
