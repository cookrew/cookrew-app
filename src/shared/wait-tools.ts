/**
 * THE QUESTION BOXES OF THE OTHER HARNESSES (owner, 2026-12-25: a question shows
 * in the chat look, whichever agent asks it). wait-choice.ts reads numbered rows
 * under a cursor; these draw their own box, and most keep out of its text what
 * the rows need: OpenCode shows its cursor by colour alone, Devin numbers its
 * rows without a dot and leaves "Other" bare, Codex takes words as notes.
 *
 * Read off real panes and answered on them (tests/fixtures/wait-tools,
 * 2026-12-25): opencode 2.5.1, Devin CLI 3000.14, agy 1.5.20, codex-cli 0.179.0.
 * In each a digit takes a row at once, or ticks it in a multi-select, and moves
 * on to the next question; ← → change question; in the words row (`typing`) a
 * digit is a word. Pi has no question tool; DeepSeek and Alma ask through
 * Cookrew's own host, whose menu wait-choice.ts reads.
 *
 * Pure: no DOM, no terminal.
 */
import { stripTermNoise } from './turn'
import { clipped, joined } from './wait-about'
import type { WaitChoice, WaitOption, WaitReview } from './wait-choice'

export type WaitTool = 'opencode' | 'devin' | 'agy' | 'codex'

const SCREEN_TAIL = 80
/** Most lines a TUI keeps under its question's footer: a status line, a path, the footer's own wrap. */
const MAX_UNDER = 3
const RULE_RE = /^\s*[─━]{10,}\s*$/
const isBlank = (line: string): boolean => line.trim() === ''
/** An input box or the transcript under it: the question is history, or a screen some other agent printed. */
const PAST_RE = /^\s*(?:[─━]{10,}|[⏺●•❯❭›>⎿└]\s|[❯❭›>]\s*$)/
const isPast = (under: readonly string[]): boolean => under.filter((line) => !isBlank(line)).length > MAX_UNDER || under.some((line) => PAST_RE.test(line))

interface Found {
  readonly question: string
  readonly sub?: string | null
  readonly options: readonly WaitOption[]
  readonly cursor: number | null
  readonly typing: boolean
  readonly steps?: { readonly done: number; readonly total: number } | null
  readonly review?: readonly WaitReview[]
}

const SUBMIT: WaitOption = { key: '', label: 'Submit', detail: null, role: 'submit' }

/** The footer: the last line that matches, at the foot of the screen; -1 when there is none. */
function footAt(lines: readonly string[], foot: RegExp): number {
  const at = lines.findLastIndex((line) => foot.test(line))
  return at < 0 || isPast(lines.slice(at + 1)) ? -1 : at
}

interface Numbered {
  readonly key: string
  readonly checked: boolean | null
  readonly cursor: boolean
  readonly text: string
  readonly more: readonly string[]
}

const TICK_RE = /^\[([ xX✔✓])\]\s+(.*)$/

/** "1. Red" rows and what stands deeper under each. */
function numberedOf(lines: readonly string[], cursor: RegExp): Numbered[] {
  return lines.reduce<Numbered[]>((rows, line) => {
    const held = cursor.test(line)
    const m = /^\s*(\d{1,2})\.\s+(\S.*)$/.exec(held ? line.replace(cursor, ' ') : line)
    if (m && Number(m[1]) === rows.length + 1) {
      const tick = TICK_RE.exec(m[2].trim())
      return [...rows, { key: m[1], checked: tick ? tick[1] !== ' ' : null, cursor: held, text: (tick ? tick[2] : m[2]).trim(), more: [] }]
    }
    const last = rows.at(-1)
    return last && !isBlank(line) ? [...rows.slice(0, -1), { ...last, more: [...last.more, line.trim()] }] : rows
  }, [])
}

const pickOf = (row: Numbered): WaitOption => {
  const option: WaitOption = { key: row.key, label: row.text, detail: row.more.length ? joined(row.more) : null }
  return row.checked === null ? option : { ...option, role: 'toggle', checked: row.checked }
}

/** The last row takes words. A multi-select's Submit is a key of its own, so a row is made for it. */
const withWords = (options: readonly WaitOption[]): WaitOption[] => {
  const all = options.map((o, i): WaitOption => (i === options.length - 1 ? { ...o, role: 'type' } : o))
  return options.some((o) => o.role === 'toggle') ? [...all, SUBMIT] : all
}

const OPENCODE_BAR_RE = /^\s*┃ ?/
const OPENCODE_FOOT_RE = /^\s*(?:⇆ tab\s+)?(?:↑↓ select\s+)?enter\b.*\besc (?:dismiss|close)\s*$/
/** The sidebar of a wide window stands right of the box, on the same rows. */
const SIDEBAR_RE = /(\S)\s{8,}\S.*$|^\s{40,}\S.*$/

/** OpenCode: "Questions" and the box under one bar; tabs when it asks several, the last of them its review. */
function opencodeOf(lines: readonly string[]): Found | null {
  const inner = lines.map((line) => (OPENCODE_BAR_RE.test(line) ? line.replace(OPENCODE_BAR_RE, '') : null))
  const end = inner.findLastIndex((line) => line !== null && OPENCODE_FOOT_RE.test(line))
  if (end < 0) return null
  // "enter submit" wraps under itself on a narrow pane, inside the bar.
  if (isPast(lines.slice(end + 1).filter((_, i) => inner[end + 1 + i] === null))) return null
  const from = inner.slice(0, end).findLastIndex((line) => line === null)
  const barred = inner.slice(from + 1, end).map((line) => (line ?? '').replace(SIDEBAR_RE, (_, kept?: string) => kept ?? ''))
  const title = barred.findLastIndex((line) => line.trim() === 'Questions')
  if (title < 0) return null
  const body = barred.slice(title + 1).filter((line) => !isBlank(line))
  const tabbed = /\sSubmit$/.test(body[0]?.trimEnd() ?? '')
  const said = tabbed ? body.slice(1) : body
  const first = said.findIndex((line) => /^\s*1\.\s+\S/.test(line))
  if (first < 0) {
    const review = said.flatMap((line): WaitReview[] => {
      const m = /^\s*(\S.*?):\s+(\S.*)$/.exec(line)
      return m ? [{ question: m[1], answer: m[2].trim() }] : []
    })
    if (!tabbed || review.length === 0) return null
    return { question: 'Ready to submit your answers?', options: [{ ...SUBMIT, label: 'Submit answers' }], cursor: null, typing: false, review }
  }
  if (first === 0) return null
  const options = withWords(numberedOf(said.slice(first), /^(?!)/).map(pickOf))
  const typing = /\besc close\s*$/.test(inner[end] ?? '')
  // Which tabs are answered is a colour there, so nothing is said of it.
  return { question: joined(said.slice(0, first).map((line) => line.trim())), options, cursor: typing ? options.findIndex((o) => o.role === 'type') : null, typing }
}

const DEVIN_FOOT_RE = /^\s*(?:↑↓ select · )?(?:␣ toggle · )?↵ confirm\b.*\besc (?:cancel|clear)\s*$/
const DEVIN_HEAD_RE = /^── (\S.*?) ─{3,}\s*$/
/** "❭ 1 Red", "□ 2 Timeline", "■ · Other" while words are typed, and one question's bare "Other". */
const DEVIN_ROW_RE = /^\s*(?:(❭)\s+)?(?:([□■])\s+)?(\d{1,2}|·)\s+(\S.*)$/
const DEVIN_OTHER_RE = /^\s+(❭\s+)?Other\s*$/

/** Devin: its question's headings are in the rule over it, its footer under another. */
function devinOf(lines: readonly string[]): Found | null {
  const end = footAt(lines, DEVIN_FOOT_RE)
  const head = end < 0 ? -1 : lines.slice(0, end).findLastIndex((line) => DEVIN_HEAD_RE.test(line))
  if (head < 0) return null
  const body = lines.slice(head + 1, end).filter((line) => !isBlank(line) && !RULE_RE.test(line))
  const rows: { key: string; tick: string | undefined; cursor: boolean; text: string; more: string[] }[] = []
  const said: string[] = []
  for (const line of body) {
    const m = DEVIN_ROW_RE.exec(line)
    const other = m || rows.length === 0 ? null : DEVIN_OTHER_RE.exec(line)
    if (m && (m[3] === '·' || Number(m[3]) === rows.length + 1)) rows.push({ key: m[3] === '·' ? '' : m[3], tick: m[2], cursor: m[1] !== undefined, text: m[4].trim(), more: [] })
    else if (other) rows.push({ key: '', tick: undefined, cursor: other[1] !== undefined, text: 'Other', more: [] })
    else if (rows.length > 0) rows.at(-1)?.more.push(line.trim())
    else said.push(line.trim())
  }
  if (rows.length < 2 || said.length === 0) return null
  const typing = body.some((line) => DEVIN_ROW_RE.exec(line)?.[3] === '·')
  const options = rows.map((row, i): WaitOption => {
    // The last row's own words stand under it, after a "└".
    const words = i === rows.length - 1 ? row.more.find((line) => line.startsWith('└'))?.slice(1).trim() : undefined
    const detail = row.more.filter((line) => !line.startsWith('└'))
    const option: WaitOption = { key: typing && row.tick ? String(i + 1) : row.key, label: words || row.text, detail: detail.length ? joined(detail) : null }
    return row.tick ? { ...option, role: 'toggle', checked: row.tick === '■' } : option
  })
  const heads = (DEVIN_HEAD_RE.exec(lines[head])?.[1] ?? '').split(' · ')
  const cursor = rows.findIndex((row) => row.cursor)
  return {
    question: joined(said).replace(/\s*\(multi-select\)$/, ''),
    sub: heads.length === 1 ? heads[0].replace(/\s+(?:✓|\d+)$/, '') : null,
    options: withWords(options),
    cursor: cursor >= 0 ? cursor : typing ? rows.length - 1 : null,
    typing,
    steps: heads.length > 1 ? { done: heads.filter((h) => h.endsWith('✓')).length, total: heads.length } : null
  }
}

const AGY_HEAD_RE = /^\s*Question (\d+)\/(\d+):\s+(\S.*)$/
const AGY_FOOT_RE = /\benter (?:Select|Submit(?: All)?|Write-in)\b.*\besc (?:Skip|Back)\s*$/
const AGY_WORDS_RE = /^\s*Your answer:\s*$/

/** agy: "Question 1/2: …" over rows whose cursor is a plain ">", and a "Your answer:" the words go in. */
function agyOf(lines: readonly string[]): Found | null {
  const end = footAt(lines, AGY_FOOT_RE)
  const head = end < 0 ? -1 : lines.slice(0, end).findLastIndex((line) => AGY_HEAD_RE.test(line))
  const m = head < 0 ? null : AGY_HEAD_RE.exec(lines[head])
  if (!m) return null
  const body = lines.slice(head + 1, end)
  const first = body.findIndex((line) => /^[>\s]\s*1\.\s+\S/.test(line))
  if (first < 0) return null
  const wordsAt = body.findIndex((line) => AGY_WORDS_RE.test(line))
  const typing = wordsAt >= 0
  const rows = numberedOf(body.slice(first, typing ? wordsAt : undefined).filter((line) => !/↑\/↓ Navigate/.test(line)), /^>\s/)
  if (rows.length < 2) return null
  const words = typing ? joined(body.slice(wordsAt + 1).filter((line) => !isBlank(line)).map((line) => line.trim())) : ''
  const options = rows.map((row, i) => (i === rows.length - 1 ? { ...pickOf(row), label: words || row.text } : pickOf(row)))
  const total = Number(m[2])
  return {
    question: joined([m[3].trim(), ...body.slice(0, first).filter((line) => !isBlank(line)).map((line) => line.trim())]),
    options: withWords(options),
    cursor: rows.findIndex((row) => row.cursor),
    typing,
    steps: total > 1 ? { done: Number(m[1]) - 1, total } : null
  }
}

const CODEX_HEAD_RE = /^\s*Question (\d+)\/(\d+)(?:\s+\((\d+) unanswered\))?\s*$/
const CODEX_FOOT_RE = /\benter to submit\b/
/** The row of its own that takes the notes; Codex adds it unless the question forbids it. */
const CODEX_OTHER_RE = /^None of the above$/
/** Codex has no row to type in: words are notes, opened with Tab on "None of the above". */
const CODEX_WORDS: WaitOption = { key: '', label: 'Type your own answer', detail: null, role: 'type' }

/** Codex's request_user_input: a description stands in a column of its own beside its row. */
function codexOf(lines: readonly string[]): Found | null {
  const end = footAt(lines, CODEX_FOOT_RE)
  const head = end < 0 ? -1 : lines.slice(0, end).findLastIndex((line) => CODEX_HEAD_RE.test(line))
  const m = head < 0 ? null : CODEX_HEAD_RE.exec(lines[head])
  if (!m) return null
  const body = lines.slice(head + 1, end)
  const first = body.findIndex((line) => /^\s*(?:›\s+)?1\.\s+\S/.test(line))
  if (first < 1) return null
  const ruled = body.findIndex((line, at) => at > first && RULE_RE.test(line))
  const list = body.slice(first, ruled < 0 ? undefined : ruled).filter((line) => !/^\s*tab to add notes\b/.test(line))
  const rows = numberedOf(list, /^\s*›\s/)
  const options = rows.map((row): WaitOption => {
    const [label, ...detail] = row.text.split(/\s{2,}/)
    const all = [...detail, ...row.more]
    return { key: row.key, label, detail: all.length ? joined(all) : null }
  })
  const other = options.some((o) => CODEX_OTHER_RE.test(o.label))
  const question = joined(body.slice(0, first).filter((line) => !isBlank(line)).map((line) => line.trim()))
  if (options.length === 0 || question === '') return null
  const total = Number(m[2])
  const cursor = rows.findIndex((row) => row.cursor)
  return {
    question,
    options: options.map((o) => (CODEX_OTHER_RE.test(o.label) ? { ...o, detail: null } : o)).concat(other ? [CODEX_WORDS] : []),
    cursor: cursor < 0 ? null : cursor,
    typing: ruled >= 0,
    steps: total > 1 ? { done: total - Number(m[3] ?? 0), total } : null
  }
}

const READERS: readonly (readonly [WaitTool, (lines: readonly string[]) => Found | null])[] = [
  ['opencode', opencodeOf],
  ['devin', devinOf],
  ['agy', agyOf],
  ['codex', codexOf]
]

/** The question another harness's own tool holds up at the foot of the screen, or null. */
export function toolChoiceOfScreen(screen: string): WaitChoice | null {
  const lines = stripTermNoise(screen).split('\n').map((line) => line.trimEnd())
  const last = lines.findLastIndex((line) => !isBlank(line))
  const tail = lines.slice(Math.max(0, last + 1 - SCREEN_TAIL), last + 1).map((line) => clipped(line, 1000))
  for (const [tool, read] of READERS) {
    const found = read(tail)
    if (!found) continue
    return {
      kind: 'menu',
      question: found.question,
      sub: found.sub ?? null,
      options: found.options,
      cursor: found.cursor,
      escIndex: null,
      ...(found.steps ? { steps: found.steps } : {}),
      ...(found.review ? { review: found.review } : {}),
      tool,
      ...(found.typing ? { typing: true } : {})
    }
  }
  return null
}

const ESC = '\x1b'
const UP = '\x1b[A'
const DOWN = '\x1b[B'
const RIGHT = '\x1b[C'
const LEFT = '\x1b[D'
const typeRow = (choice: WaitChoice): number => choice.options.findIndex((o) => o.role === 'type')
/** Out of the words row, where digits and ← → are the words'. Devin's Esc would clear them. */
const leave = (choice: WaitChoice): string[] => (choice.typing ? [choice.tool === 'devin' ? UP : ESC] : [])
const arrows = (from: number, to: number): string[] => (to === from ? [] : [(to > from ? DOWN : UP).repeat(Math.abs(to - from))])

/** What a row sends, one entry per write; null when it cannot (native/app/wait_tools.go says the same). */
export function toolRowKeys(choice: WaitChoice, index: number): string[] | null {
  const option = choice.options[index]
  if (!option) return null
  if (option.role === 'submit') {
    if (choice.review || choice.tool === 'devin') return ['\r']
    // OpenCode has no key for it: the next tab is the next question, or the review.
    if (choice.tool === 'opencode') return choice.typing ? ['\r', RIGHT] : [RIGHT]
    // agy, on its closed words row, would open it again.
    return !choice.typing && choice.cursor === typeRow(choice) ? [UP, '\r'] : ['\r']
  }
  if (option.role === 'type') {
    if (choice.typing || choice.tool === 'codex') return []
    if (option.key !== '') return [option.key]
    return choice.cursor === null ? null : arrows(choice.cursor, index)
  }
  return option.key === '' ? (choice.cursor === null ? null : [...arrows(choice.cursor, index), '\r']) : [...leave(choice), option.key]
}

/** Words typed from the box: into the row that takes them, over what it held, and Enter where that ends it. */
export function toolWordsKeys(choice: WaitChoice, text: string): string[] | null {
  const at = typeRow(choice)
  if (at < 0) return null
  if (choice.tool === 'codex') {
    // Esc closes open notes and clears them; the row the notes go with is the one over the words'.
    return choice.cursor === null ? null : [...leave(choice), ...arrows(choice.cursor, at - 1), '\t', text, '\r']
  }
  const move = toolRowKeys(choice, at)
  if (move === null) return null
  // In a multi-select Enter would send the lot, but in OpenCode, where it closes the row.
  const ends = choice.tool === 'opencode' || !choice.options.some((o) => o.role === 'toggle')
  return [...move, '\x05\x15', text, ...(ends ? ['\r'] : [])]
}

export const toolStepKeys = (choice: WaitChoice, dir: -1 | 1): string[] => [...leave(choice), dir < 0 ? LEFT : RIGHT]
