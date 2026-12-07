// THE OWNER'S DRAFT IN A SHARED INPUT BOX (owner 2026-12-07: "记录原来的输入框，
// 你直接发你要的信息，发完恢复输入框。这么简单的事情").
//
// `cookrew ask --no-wait` admits through the dispatch gate, which refuses while
// the owner is composing in that agent's input box (dispatch.ts · ownerComposing).
// Rather than waiting for a person to submit, take their draft out, send, and put
// it back: clear with the one proven op (Ctrl-U per line), paste it back with
// bracketed paste so it never submits, and leave the caret at the end.

export interface DraftSession {
  /** What the pane shows now (PtySession.viewportText). */
  viewportText(): string
  write(data: string): void
}

export interface OwnerDraft {
  readonly text: string
  readonly lines: number
}

/** Markers a prompt line starts with: Claude Code, Codex, a shell. */
const PROMPT = /[❯›➜]/
/** The footer under an input box, which is not part of the draft. */
const FOOTER = /^(⏵|esc\b|shift\+tab|\? for shortcuts|bypass permissions|context left|tab to|ctrl\+|⏎|enter\b)/i

/** ownerDraftOf reads the prompt line(s) at the foot of a pane, or null when none is visible. */
export function ownerDraftOf(viewport: string): OwnerDraft | null {
  const rows = viewport.split('\n')
  let at = -1
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (PROMPT.test(rows[i])) {
      at = i
      break
    }
  }
  if (at < 0) return null
  const body = rows.slice(at)
  body[0] = body[0].slice(body[0].search(PROMPT) + 1).replace(/^\s/, '')
  const draft: string[] = []
  for (const row of body) {
    const text = row.replace(/\s+$/, '')
    if (FOOTER.test(text.trim())) break
    draft.push(text)
  }
  while (draft.length > 0 && draft[draft.length - 1].trim() === '') draft.pop()
  const text = draft.join('\n')
  return text.trim() === '' ? null : { text, lines: Math.max(1, draft.length) }
}

/**
 * sendPastOwnerDraft takes the visible draft out, runs send (which must return once
 * its delivery has landed), and pastes the draft back. `clearOwner` drops the
 * composing mark once the box is cleared; with no draft it only runs send.
 */
export async function sendPastOwnerDraft<T>(
  session: DraftSession,
  clearOwner: () => void,
  send: () => Promise<T>
): Promise<{ result: T; draft: OwnerDraft | null }> {
  const draft = ownerDraftOf(session.viewportText())
  if (draft === null) return { result: await send(), draft: null }
  for (let i = 0; i < draft.lines; i += 1) session.write('\x15') // Ctrl-U
  clearOwner()
  try {
    return { result: await send(), draft }
  } finally {
    // Bracketed paste: a multi-line draft goes back without pressing Enter.
    session.write(`\x1b[200~${draft.text}\x1b[201~`)
  }
}
