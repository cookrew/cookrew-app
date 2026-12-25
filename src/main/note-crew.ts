/**
 * A WORKSPACE'S CREW AS THE TODO SHEET SHOWS IT (owner 12-08: 「把TODO从BOARD View里面分离出来，
 * 把agents分不同状态显示到note.cookrew.dev中…BOARD仅保留搜索功能。agents信息不丢」).
 *
 * The sheet (note-site/page.html) lists every agent of its workspace beside the
 * lines, grouped by state, with what the Board's agent rows carried: its harness,
 * ORCH, role, turns, how long ago, its latest output, and what it waits on. The
 * Note host reads this every 1.5 s while a page is open (note-site/server.mjs ·
 * agents) and pushes it when it changed. It is loopback only, like the sheet.
 */

import type { NoteAgent } from '../../note-site/server.mjs'
import type { TerminalNodeData } from '../shared/model'
import type { TerminalActivity } from '../shared/turn'
import { boardName } from './todo-board'

export const NOTE_TEXT_MAX = 140

export interface NoteCrewDeps {
  /** The workspace the sheet belongs to: shown on each row, as the Board's rows said it. */
  readonly workspace: string
  /** The agent's latest turn activity, if this daemon has heard one. */
  readonly activity: (terminalId: string) => TerminalActivity | undefined
  /** Whether a mirror of its pane is attached here. */
  readonly live: (terminalId: string) => boolean
  /** When its state last changed (ms), if known. */
  readonly since: (terminalId: string) => number | null
}

/** One line, at most NOTE_TEXT_MAX characters; null when nothing is left. */
export function oneLine(text: string | null | undefined): string | null {
  if (typeof text !== 'string') return null
  const flat = text.replace(/\s+/g, ' ').trim()
  if (!flat) return null
  const chars = Array.from(flat)
  return chars.length > NOTE_TEXT_MAX ? `${chars.slice(0, NOTE_TEXT_MAX - 1).join('')}…` : flat
}

/**
 * Only an agent at rest can be offline (owner 12-06). A start drops every mirror and takes them up as
 * cards are opened: three agents at work in herdr read "offline" on the sheet for half an hour after an
 * update (2026-12-25), beside the lines they held.
 */
export function noteState(activity: TerminalActivity | undefined, live: boolean): NoteAgent['state'] {
  switch (activity?.phase) {
    case 'waiting':
      return 'waiting'
    case 'thinking':
      return 'working'
    case 'replied':
      return 'replied'
    default:
      return live ? 'idle' : 'offline'
  }
}

/** What it is doing or did last, in a line: the live status, else its last tool, else its message. */
function tailOf(activity: TerminalActivity | undefined): string | null {
  const glance = activity?.glance
  return oneLine(glance?.status) ?? oneLine(glance?.tools?.[glance.tools.length - 1]) ?? oneLine(glance?.message) ?? oneLine(activity?.reply)
}

/** What it asks of the owner while it waits: the question of its menu, else its last words. */
function askOf(activity: TerminalActivity | undefined): string | null {
  if (activity?.phase !== 'waiting') return null
  return oneLine(activity.waitChoice?.question) ?? oneLine(activity.glance?.message) ?? 'Needs you'
}

/** The workspace's agent cards as the sheet lists them: shells and served sessions are not crew. */
export function noteCrew(terminals: readonly TerminalNodeData[], deps: NoteCrewDeps): NoteAgent[] {
  return terminals
    .filter((node) => node.command.trim() !== '' && !node.servedSession)
    .map((node) => {
      const activity = deps.activity(node.id)
      const state = noteState(activity, deps.live(node.id))
      return {
        name: boardName(node.name),
        state,
        harness: node.preset,
        role: node.role,
        orch: node.orch,
        workspace: deps.workspace,
        turns: activity?.turnCount ?? 0,
        since: deps.since(node.id),
        tail: state === 'offline' ? null : tailOf(activity),
        ask: askOf(activity)
      }
    })
}
