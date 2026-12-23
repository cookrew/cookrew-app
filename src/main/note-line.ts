import { randomUUID } from 'node:crypto'
import { noteKeyOf, noteTitleOf, type MomentNote } from './notifier'

/**
 * THE PHONE APP'S LINE OF NOTIFICATIONS (owner 2026-12-23: the phone is told as an IM is). The
 * app holds one quiet stream to each of its machines while it is out of sight (note-line-routes.ts):
 * the same moments the desktop and the browsers are told (index.ts · tellOwner), and each one's end,
 * so what is read on any screen leaves the phone's at once. The whole canvas's stream is hundreds of
 * kilobytes a minute; this one is silent until somebody wants the owner.
 *
 * It is a BOOK, not a queue: a phone that was away reads what still stands and compares by `at`, so
 * nothing has to be kept per phone and nothing is lost to a line that dropped.
 *
 * It says the words too, which a browser's push never does (notifier.ts): they go only to the
 * owner's own paired phone, over that phone's own line to this machine.
 */

export interface LineNote {
  /** One per agent (`agent:<id>`) or artifact (`item:<id>`): a newer one replaces it. */
  readonly tag: string
  readonly title: string
  /** Where: the workspace's name. */
  readonly place: string
  /** The reply's or the question's first words; '' when there are none. */
  readonly text: string
  readonly workspaceId: string
  readonly agentId: string | null
  readonly itemId: string | null
  /** Told without a sound: an artifact made or changed, which asks nothing. */
  readonly quiet: boolean
  /** Epoch ms on this machine, each later than the one before it. */
  readonly at: number
}

export type LineEvent = { readonly kind: 'note'; readonly note: LineNote } | { readonly kind: 'clear'; readonly tag: string }

export interface NoteLine {
  /** This launch's name: standing notes are compared only within one. */
  readonly boot: string
  tell: (moment: MomentNote, words?: string | null) => void
  settle: (tag: string) => void
  settleWorkspace: (workspaceId: string) => void
  standing: () => readonly LineNote[]
  on: (listener: (event: LineEvent) => void) => () => void
}

/** The newest this many stand; an owner away for a week does not come back to a thousand. */
export const STANDING_MAX = 60
export const WORDS_MAX = 300

/** A reply's first words as one line of plain text: its Markdown marks are not for a notification. */
export function lineWords(raw: string | null | undefined): string {
  const plain = (raw ?? '')
    .replace(/```[^\n]*/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+])\s+/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\p{Cc}|\s/gu, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
  const chars = [...plain]
  return chars.length > WORDS_MAX ? `${chars.slice(0, WORDS_MAX - 1).join('')}…` : plain
}

export function createNoteLine(deps: { served: (workspaceId: string) => boolean; now: () => number }): NoteLine {
  let notes: ReadonlyMap<string, LineNote> = new Map()
  let listeners: readonly ((event: LineEvent) => void)[] = []
  let last = 0

  const emit = (event: LineEvent): void => {
    for (const listener of listeners) {
      try {
        listener(event)
      } catch (error) {
        console.error('A phone could not be told:', error)
      }
    }
  }
  const settle = (tag: string): void => {
    // An agent's end is said even when nothing stands here: the phone may still show one from
    // before this app started again. An artifact's is not: the owner's own typing in a note ends it too.
    if (!notes.has(tag) && !tag.startsWith('agent:')) return
    notes = new Map([...notes].filter(([held]) => held !== tag))
    emit({ kind: 'clear', tag })
  }

  return {
    boot: randomUUID(),
    tell(moment, words) {
      // Another machine tells the phone of its own.
      if (moment.machine || deps.served(moment.workspaceId)) return
      const tag = noteKeyOf(moment)
      const artifact = moment.kind === 'artifact'
      const quiet = artifact && moment.asks === undefined
      // An artifact changed again under its standing note is the same news.
      if (quiet && notes.has(tag)) return
      last = Math.max(deps.now(), last + 1)
      const note: LineNote = {
        tag,
        title: noteTitleOf(moment),
        place: moment.workspaceName,
        text: lineWords(words),
        workspaceId: moment.workspaceId,
        agentId: artifact ? null : moment.agentId,
        itemId: artifact ? moment.itemId : null,
        quiet,
        at: last
      }
      notes = new Map([...[...notes].filter(([held]) => held !== tag), [tag, note] as const].slice(-STANDING_MAX))
      emit({ kind: 'note', note })
    },
    settle,
    settleWorkspace(workspaceId) {
      for (const note of [...notes.values()]) if (note.workspaceId === workspaceId) settle(note.tag)
    },
    standing: () => [...notes.values()],
    on(listener) {
      listeners = [...listeners, listener]
      return () => {
        listeners = listeners.filter((held) => held !== listener)
      }
    }
  }
}
