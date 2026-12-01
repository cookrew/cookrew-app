// A TURN AS A PICTURE (the share poster, owner 2026-12-02).
//
// The owner wants a turn, or a run of turns, sent into WeChat, Slack or
// Telegram the way Smartisan Notes sends a note: you pick the words, pick a
// paper, and get one tall image with the brand at the foot. That image also
// works as an ad, so the foot says what made it and how to find it.
//
// This file holds only the decisions, with no DOM and no canvas, so each one
// is pinned by a unit test: what a turn reads as on paper, which home paths
// are hidden, how a selection grows, and how large the picture can get before
// a phone refuses to draw it.

import { isHarnessNotice, noticeLine } from '../../../shared/harness-notice'
import type { TraceBlock } from '../../../shared/trace-blocks'
import { chatLegsOf } from '../chat-fold'

/** The papers a poster can be printed on. Smartisan's idea: the same words, a few looks. */
export const POSTER_THEMES = ['paper', 'ink', 'mint', 'night'] as const
export type PosterTheme = (typeof POSTER_THEMES)[number]

export const POSTER_THEME_LABEL: Record<PosterTheme, string> = {
  paper: 'Paper',
  ink: 'Ink',
  mint: 'Mint',
  night: 'Night'
}

/** Where the foot's QR code and its printed address both point. */
export const POSTER_SITE = 'https://cookrew.dev'
export const POSTER_SITE_LABEL = 'cookrew.dev'
/** The site's own headline (registry/src/site-content.ts HEADLINE), so the ad says one thing everywhere. */
export const POSTER_HEADLINE = 'Let your tokens flow freely.'

/** One piece of a turn as the poster prints it: your words, or the agent's. */
export type PosterPiece =
  | { kind: 'you'; text: string }
  | { kind: 'notice'; text: string }
  | { kind: 'agent'; text: string; steps: number }

export interface PosterTurn {
  index: number
  pieces: PosterPiece[]
  /** Pictures pasted into the prompt. The poster names them; it does not print them. */
  pictures: number
}

export interface PosterOptions {
  /** Replace /Users/<name> and /home/<name> with ~ (on by default: the picture leaves this machine). */
  hidePaths: boolean
}

// A home path starts at a boundary (not inside a word or a URL): the `/home/`
// of https://example.com/home/x is a page, not somebody's folder.
const HOME_PATH = /(^|[^\w.-])(?:\/Users|\/home)\/[^/\s'"`)\]]+/g
const WINDOWS_HOME = /(^|[^\w.-])[A-Za-z]:\\Users\\[^\\\s'"`)\]]+/g

/** Your home folder's name is who you are. A picture that leaves the machine says ~ instead. */
export function hideHomePaths(text: string): string {
  return text.replace(HOME_PATH, '$1~').replace(WINDOWS_HOME, '$1~')
}

/**
 * A traced turn as the poster prints it: the prompt, then each stretch of work
 * as one agent piece (its answer, and how many steps it took to get there),
 * with anything you said mid-turn standing between them. Steps are counted,
 * never printed: a share is the conversation, not the tool log.
 */
export function posterTurnOf(block: TraceBlock, options: PosterOptions): PosterTurn {
  const clean = (text: string): string => (options.hidePaths ? hideHomePaths(text) : text).trim()
  const pieces: PosterPiece[] = []
  if (isHarnessNotice(block.prompt)) pieces.push({ kind: 'notice', text: clean(noticeLine(block.prompt)) })
  else if (block.prompt.trim()) pieces.push({ kind: 'you', text: clean(block.prompt) })
  for (const leg of chatLegsOf(block)) {
    if (leg.words !== null && leg.command === undefined && leg.words.trim()) {
      pieces.push({ kind: 'you', text: clean(leg.words) })
    }
    const steps = leg.fold.steps.length + (leg.fold.after?.length ?? 0)
    const answer = clean(leg.fold.answer)
    if (answer || steps > 0) pieces.push({ kind: 'agent', text: answer, steps })
  }
  return { index: block.index, pieces, pictures: block.images?.length ?? 0 }
}

/** "T7", or "T3–T5" for a run, or "T2 · T6 · T9" when the picks are apart. */
export function turnRangeLabel(indices: readonly number[]): string {
  const sorted = [...indices].sort((a, b) => a - b)
  if (sorted.length === 0) return ''
  if (sorted.length === 1) return `T${sorted[0]}`
  const contiguous = sorted.every((n, i) => i === 0 || n === sorted[i - 1] + 1)
  if (contiguous) return `T${sorted[0]}–T${sorted[sorted.length - 1]}`
  if (sorted.length <= 4) return sorted.map((n) => `T${n}`).join(' · ')
  return `${sorted.length} turns`
}

/**
 * A click on a turn in the picker. A plain click toggles that one; a shift
 * click fills every turn between the last one clicked and this one, the way a
 * file list does. The last turn left selected can't be taken out: a poster of
 * nothing is not a choice worth offering.
 */
export function pickTurn(
  selected: readonly number[],
  order: readonly number[],
  index: number,
  anchor: number | null,
  shift: boolean
): number[] {
  if (shift && anchor !== null && order.includes(anchor)) {
    const a = order.indexOf(anchor)
    const b = order.indexOf(index)
    if (b >= 0) {
      const span = order.slice(Math.min(a, b), Math.max(a, b) + 1)
      return order.filter((n) => selected.includes(n) || span.includes(n))
    }
  }
  if (selected.includes(index)) {
    return selected.length === 1 ? [...selected] : selected.filter((n) => n !== index)
  }
  return order.filter((n) => selected.includes(n) || n === index)
}

/** The turn the sheet opens on: the one you are looking at, else the newest. */
export function openingTurn(order: readonly number[], inView: number | null): number | null {
  if (inView !== null && order.includes(inView)) return inView
  return order.length > 0 ? order[order.length - 1] : null
}

/**
 * HOW SHARP THE PICTURE CAN BE.
 *
 * A canvas has limits, and the phone's are the tightest: iOS Safari refuses a
 * canvas over about 16.7 million pixels, and Chromium refuses a side over
 * 32,767. Within them a poster is drawn at 2x so it stays crisp when an IM
 * shows it full-screen; a long one gives up sharpness before it gives up
 * existing, down to 1x. Below 1x the words would blur, so the answer is null
 * and the sheet asks for fewer turns instead.
 */
export const POSTER_MAX_PIXELS = 16_000_000
export const POSTER_MAX_SIDE = 32_000

export function posterScale(width: number, height: number): number | null {
  if (width <= 0 || height <= 0) return null
  const byArea = Math.sqrt(POSTER_MAX_PIXELS / (width * height))
  const bySide = POSTER_MAX_SIDE / Math.max(width, height)
  const scale = Math.min(2, byArea, bySide)
  if (scale < 1) return null
  return Math.floor(scale * 100) / 100
}

/** cookrew-<agent>-T3-T5.png: readable in a downloads folder, and safe on every file system. */
export function posterFileName(agentName: string, indices: readonly number[]): string {
  const agent =
    agentName
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .toLowerCase()
      .slice(0, 40) || 'agent'
  const sorted = [...indices].sort((a, b) => a - b)
  const contiguous = sorted.every((n, i) => i === 0 || n === sorted[i - 1] + 1)
  // A run names its ends; picks that are apart are a COUNT, never a fake range.
  const span =
    sorted.length === 0
      ? 'turns'
      : sorted.length === 1
        ? `T${sorted[0]}`
        : contiguous
          ? `T${sorted[0]}-T${sorted[sorted.length - 1]}`
          : `${sorted.length}-turns`
  return `cookrew-${agent}-${span}.png`
}

/** The date printed in the poster's head: "2 Dec 2026". */
export function posterDate(at: number): string {
  const date = new Date(at)
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${date.getDate()} ${months[date.getMonth()]} ${date.getFullYear()}`
}

/** A one-letter face for the agent: the poster carries no app stylesheet to draw the canvas avatar with. */
export function agentInitial(name: string): string {
  const first = Array.from(name.trim())[0] ?? '?'
  return first.toUpperCase()
}
