/**
 * WHO SENT A PROMPT — on its first line, in its own words.
 *
 * Herdr delivers `agent prompt` text exactly as a person's typing, and records
 * nothing about who sent it (herdr#2180, herdr#2871 closed not planned; the
 * open idea is discussion herdr#3584). The receiving harness even writes a
 * peer's message into its transcript as human input. The convention herdr
 * users settled on is a signature line, `[from: <agent>]`, on every
 * agent-to-agent message; its weakness there is that a sender may forget it.
 * Cookrew delivers every `cookrew ask` and `cookrew recruit --prompt` itself,
 * so here it is never forgotten: the receiver knows the prompt is a peer's,
 * not the owner's, and the sender lives in the prompt — in the turn ledger,
 * the transcript, anywhere the prompt goes — so no restart can lose it (the
 * Agents view's slips read it back: native/app/crew_slips.go).
 */

/**
 * The signature: `[from: Name] ` opening the prompt, on its first line, so a one-line prompt stays
 * one line (a harness may fold a pasted multi-line prompt, and the delivery check reads its start).
 * A signature alone on its own line is read too.
 */
export const SENDER_LINE = /^\[from: ([^\]\r\n]{1,120})\](?:[ \t]+|[ \t]*\r?\n)/

/** A name as the signature line can hold it: one line, no closing bracket. */
function signable(name: string): string {
  return name.replace(/[\]\r\n]+/g, ' ').trim() || 'agent'
}

/** text, opened by its sender's signature line (once: a signed prompt is left as it is). */
export function signPrompt(sender: string, text: string): string {
  if (SENDER_LINE.test(text)) return text
  return `[from: ${signable(sender)}] ${text}`
}

/** Who signed text, and text without the signature line (from: null when unsigned). */
export function senderOf(text: string): { from: string | null; text: string } {
  const m = SENDER_LINE.exec(text)
  if (!m) return { from: null, text }
  return { from: m[1].trim(), text: text.slice(m[0].length) }
}
