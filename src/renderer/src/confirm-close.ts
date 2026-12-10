import type { CanvasNode } from '../../shared/model'
import { browserTabs } from '../../shared/model'
import { secretSlotsOf, withoutSlotLines } from '../../shared/secret-slot'
import type { TurnPhase } from '../../shared/turn'

/**
 * What a close confirmation says.
 *
 * A confirm that only asks "are you sure?" trains people to click through it,
 * because it adds a step without adding information. These prompts name the
 * thing being closed and what closing it actually costs — which differs enough
 * per kind that one generic sentence would be wrong for two of the three:
 *
 *   terminal  ends a live session, but the roster can RECOVER it
 *   note      the text exists nowhere else — the only truly lossy one
 *   browser   closes N tabs, cheap to reopen
 *   served    ends a session on SOMEONE ELSE's machine, which nothing here
 *             can recover — and on a paid door, one that was bought
 *
 * `danger` is reserved for the cases where something is lost or interrupted,
 * so the loud styling still means something when it appears.
 *
 * Pure, so the copy and the danger rule are unit-tested without a DOM.
 */
export interface ClosePrompt {
  title: string
  /** Which one — name, preset, or the note's first line. */
  subject: string
  /** What closing it costs, in plain words. */
  consequence: string
  confirmLabel: string
  /** True when something is genuinely lost or a live turn is interrupted. */
  danger: boolean
}

/** First non-empty line, trimmed and capped — enough to tell two notes apart. */
function firstLine(text: string, max = 48): string {
  const line = text.split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/**
 * Only the phase is consulted, so that is all this asks for — a full
 * TerminalActivity would be a dependency on fourteen fields it never reads.
 * A real activity satisfies it structurally.
 */
export function closePrompt(
  node: CanvasNode,
  activity?: { phase: TurnPhase } | null
): ClosePrompt {
  if (node.kind === 'note') {
    // A secret note is named by its name: its first line is only a slot.
    if (secretSlotsOf(node.content).length > 0) {
      return {
        title: 'Delete this secret note?',
        subject: node.name,
        consequence: withoutSlotLines(node.content).length > 0 ? 'Its text and its slots are not kept anywhere else.' : 'Its slots go with it.',
        confirmLabel: 'Delete note',
        danger: true,
      }
    }
    const line = firstLine(node.content)
    return {
      title: 'Delete this note?',
      subject: line.length > 0 ? line : 'Empty note',
      // The genuinely irreversible one: no session to resume, no page to
      // reopen. Say so plainly rather than sharing the agents' softer wording.
      consequence:
        line.length > 0
          ? 'Its text is not kept anywhere else.'
          : 'Nothing is written in it yet.',
      confirmLabel: 'Delete note',
      danger: line.length > 0,
    }
  }

  if (node.kind === 'browser') {
    const count = browserTabs(node).length
    return {
      title: 'Close this browser?',
      subject: node.name,
      consequence: `${count} ${count === 1 ? 'tab' : 'tabs'} will close. Pages can be opened again.`,
      confirmLabel: 'Close browser',
      danger: false,
    }
  }

  // A PLACED ORCH CARD IS NOT A LOCAL AGENT, and closing it is not recoverable
  // from the roster — the session lives at the author's app, and re-importing
  // admits a NEW one. On a paid door that is a purchase, so the prompt quotes
  // what was actually paid (kept at admission, never re-derived) and wears
  // `danger`. Placed before the ordinary terminal answer, which would
  // otherwise promise a recovery that does not exist here.
  if (node.servedSession) {
    const { paid, slug } = node.servedSession
    return {
      title: 'End this session?',
      subject: node.name,
      consequence: paid
        ? `You paid ${paid.price} ${paid.asset} for it. Starting again later is a new session at the same price. Files it made stay on @${slug}'s machine, not yours.`
        : `Starting again opens a new one. Its owner lends this door a limited number, so a new session may not be available.`,
      confirmLabel: 'End session',
      // Money is the line: a free session costs a seat, a paid one costs money.
      danger: paid !== undefined
    }
  }

  const working = activity?.phase === 'thinking'
  const waiting = activity?.phase === 'waiting'
  const role = node.role ? ` · ${node.role}` : ''
  return {
    title: 'Retire this agent?',
    subject: `${node.name} · ${node.preset}${role}${node.orch ? ' · ORCH' : ''}`,
    consequence: working
      ? 'It is working right now — that turn is lost. You can recover the agent from Agents.'
      : waiting
        ? 'It is waiting on you — that question goes unanswered. You can recover the agent from Agents.'
        : 'Ends its session. You can recover the agent from Agents.',
    confirmLabel: 'Retire agent',
    danger: working || waiting,
  }
}

/**
 * WHAT A NOTE'S DELETE CAN TAKE WITH IT (owner, 2026-11-05). A sealed value
 * lives in the store, not in the note, so removing the card leaves it readable
 * unless the owner says otherwise. `remove` is what the dialog may offer: the
 * note's slots that are sealed. `shared` is held back, because another note on
 * this canvas still has a slot for it and would be left pointing at nothing.
 */
export interface NoteSecrets {
  remove: string[]
  shared: { name: string; by: string }[]
}

export function noteSecrets(node: CanvasNode, sealed: readonly string[], cards: readonly CanvasNode[]): NoteSecrets {
  if (node.kind !== 'note') return { remove: [], shared: [] }
  const others = cards.filter((card) => card.kind === 'note' && card.id !== node.id)
  const holder = (name: string): CanvasNode | undefined =>
    others.find((card) => card.kind === 'note' && secretSlotsOf(card.content).includes(name))
  const names = secretSlotsOf(node.content).filter((name) => sealed.includes(name))
  return {
    remove: names.filter((name) => holder(name) === undefined),
    shared: names.flatMap((name) => {
      const by = holder(name)
      return by ? [{ name, by: by.name }] : []
    })
  }
}

/** The confirm button, naming what it will do. */
export function closeLabel(label: string, values: number): string {
  return values === 0 ? label : `${label} and ${values} ${values === 1 ? 'value' : 'values'}`
}

/**
 * The values, one at a time, stopping at the first that fails. They go before
 * the card: a failure leaves the note, and with it the slot to try again from.
 * A name already gone answers false, which is what was asked for.
 */
export async function removeSecrets(
  names: readonly string[],
  remove: (name: string) => Promise<boolean>
): Promise<{ ok: true } | { ok: false; error: string }> {
  for (const name of names) {
    try {
      await remove(name)
    } catch (reason) {
      return { ok: false, error: `${name} could not be deleted: ${reason instanceof Error ? reason.message : String(reason)}` }
    }
  }
  return { ok: true }
}
