/**
 * THE WAIT CHOICE BOX's reading (owner task, 2026-11-04; cut
 * docs/avatar-send-tasks/g-choice). The turn tracker already says an agent
 * waits on you (turn.ts · detectAttention) and keeps the question's lines;
 * this turns them into the menu its TUI is showing, so the prompt box can
 * offer the same answers as rows. Anything it cannot read is null: no box,
 * the keys stay.
 *
 *   menu  Claude Code permission, plan-approval and question menus
 *         ("❯ 1. Yes"), Codex approvals ("› 1. Yes, proceed (y)"). Read as
 *         the LAST numbered block on screen, counted from 1, with the TUI's
 *         cursor on a row or its own footer under it ("Esc to cancel"), and
 *         nothing much after it: a numbered list in a reply is not a menu.
 *   yn    a confirm ending the screen: "(y/n)?", "[Y/n]", npx's "(y)".
 *
 * A QUESTION TOOL (AskUserQuestion) has more in it (tests/wait-choice-tabs.test.ts,
 * keys measured on a live pane): a tab row of questions, a question with no
 * "?", descriptions under each row, a row to type in, a chat row, and in a
 * multi-select ticks and an unnumbered Submit. It can run to 30 lines on a
 * narrow pane, so the whole screen is read here (waitChoiceOfScreen), not the
 * activity's summary tail.
 *
 * Claude Code 2.1.358 draws the tool anew: "Ask · <heading>" or a tab row
 * "Ask  Color ✔   Parts   Submit" over it, "Type something else" as its last
 * row, no chat row, "Next" for a multi-select's Submit, and a review of
 * "Color:  Teal" lines. Its keys are as before (measured the same way).
 *
 * Read against real panes, Claude Code 2.1.316 and 2.1.358 and codex-cli 0.166.0
 * (tests/fixtures/wait-choice). Pure: no DOM, no terminal.
 */

import { cleanTurnLines, stripTermNoise } from './turn'
import { aboutOfScreen, clipped, joined, type WaitAbout } from './wait-about'
import { toolChoiceOfScreen, toolRowKeys, toolStepKeys, toolWordsKeys, type WaitTool } from './wait-tools'

/** What a row does beyond picking: a tick, words typed in it, the multi-select's Submit, leaving to chat. */
export type WaitRole = 'toggle' | 'type' | 'submit' | 'chat'

export interface WaitOption {
  /** The key on the row: its number, or y / n. */
  readonly key: string
  readonly label: string
  /** A line under it (a question tool's description, a hint after " · "). */
  readonly detail: string | null
  /** Absent: the row picks. */
  readonly role?: WaitRole
  /** A multi-select row's tick. */
  readonly checked?: boolean
}

/** One answer on a question tool's Review tab. */
export interface WaitReview {
  readonly question: string
  readonly answer: string
}

export interface WaitChoice {
  readonly kind: 'menu' | 'yn'
  readonly question: string
  /** What it is about, when the screen says: "Edit · a.ts · +1 −1", "$ touch c.txt". */
  readonly sub: string | null
  readonly options: readonly WaitOption[]
  /** The row the TUI's cursor is on (a confirm's default), if known. */
  readonly cursor: number | null
  /** The row that is the TUI's own Esc ("No", "Tell Claude what to change"): Esc, then type. */
  readonly escIndex: number | null
  /** A question tool's tabs: how many of its questions are answered. */
  readonly steps?: { readonly done: number; readonly total: number }
  /** What the Review tab says will be sent. */
  readonly review?: readonly WaitReview[]
  /** What a permission asks to do, off the whole box (shared/wait-about.ts). Never part of the menu's identity. */
  readonly about?: WaitAbout
  /** Whose question box it is, when its keys are its own (shared/wait-tools.ts). */
  readonly tool?: WaitTool
  /** That box's words row is open: digits are words there. */
  readonly typing?: boolean
}

const OPTION_RE = /^(\s*)([❯›>▶►]\s*)?(\d{1,2})[.)]\s+(\S.*)$/
/** A menu's own footer: the TUI is showing a selector. */
const FOOTER_RE = /esc to cancel|enter to (select|confirm)|press enter|↑\/↓|enter continue|esc back/i
/** Most lines a menu's footer and frame leave under its last row. */
const MAX_AFTER = 4
/** How far above the rows a question is looked for. */
const QUESTION_REACH = 10
/**
 * Where the question's region ends, going up: a rule, an entry of the
 * transcript (Claude's ⏺, Codex's •), a question tool's ☐ heading, a prompt
 * echo (❯ or › not before a number).
 */
const STOP_RE = /^\s*(?:[╌┄┈─━▔▁-]{6,}|[⏺●•☐☒]\s|[❯›]\s+(?!\d{1,2}[.)]\s))/
/** A question tool's tab row: "←  ☒ dns-edge  ☐ scope  ✔ Submit  →". */
const TABS_RE = /^\s*←\s.*[☐☒].*→\s*$/
/** The head of a question tool since 2.1.358: "Ask · Color", or its tabs, "Ask  Color ✔   Parts   Submit". */
const ASK_HEAD_RE = /^\s*Ask(?:\s+·\s+(\S.*)|\s{2,}(\S.*))$/
/** A multi-select's Submit ("Next" before the last question): no number, its own cursor. */
const SUBMIT_RE = /^\s*([❯›>▶►]\s*)?(Submit|Next)\s*$/
const REVIEW_ROW_RE = /^submit answers$/i
const TICK_RE = /^\[([ xX✔✓])\]\s+(.*)$/
const CHAT_RE = /^chat about this\b/i
const TYPE_RE = /^type something(?: else)?\.?$/i
const QUOTE_RE = /^\s*[│┃]\s?/
/** Most lines a question tool's question runs to. */
const TOOL_QUESTION_REACH = 16
/** How far up a screen a menu is looked for. */
const SCREEN_TAIL = 80
const FRAME_RE = /^[─━▔▁]{30,}/
/** An entry of the transcript or a prompt echo: what came before this question. */
const ENTRY_RE = /^\s*(?:[⏺●•]\s|[❯›]\s+(?!\d{1,2}[.)]\s))/
const HEADING_RE = /^\s*[☐☒]\s*/
const RULE_RE = /^\s*[╌┄┈]{6,}\s*$/
/** Shortcut hints the labels carry: "(y)", "(p)", "(esc)", "(shift+tab)", "shift+tab to …". */
const HINT_RE = /\s*\((?:esc|shift\+tab|ctrl\+\w|[a-z])\)\s*$/i
const HINT_LINE_RE = /^\(?(?:esc|shift\+tab|ctrl\+\w)\)?(?:\s+to\b.*)?$/i
/** The rows that ARE the TUI's own Esc: reject, and hand the prompt back to be typed in. */
const ESC_LABEL_RE = /^(?:no|no, and tell (?:claude|codex|it) what to do differently|no, keep planning|tell (?:claude|codex) what to change)\.?$/i
const YN_RE = /^(.*?)\s*[([]\s*([yY])(?:\s*\/\s*([nN]))?\s*[)\]]\s*([?:]?)\s*$/
/** Claude Code's tool boxes, as their header reads, and the word the sub uses. */
const TOOL_HEADS: Record<string, string> = {
  'edit file': 'Edit',
  'create file': 'Create',
  'write file': 'Write',
  'bash command': 'Bash',
  'read file': 'Read',
  'fetch': 'Fetch',
  'web search': 'Search',
  'edit notebook': 'Notebook'
}

interface Row {
  readonly at: number
  readonly indent: number
  readonly number: number
  readonly cursor: boolean
  readonly text: string
  readonly more: string[]
  readonly submit?: true
}

const isBlank = (line: string): boolean => line.trim() === ''

/** The numbered blocks on screen, top to bottom, each with the line after its last row. */
function blocksOf(lines: readonly string[]): Array<{ rows: Row[]; end: number }> {
  const blocks: Array<{ rows: Row[]; end: number }> = []
  let open: { rows: Row[]; end: number } | null = null
  lines.forEach((line, at) => {
    const m = OPTION_RE.exec(line)
    const indent = m ? m[1].length + (m[2]?.length ?? 0) : 0
    const last = open?.rows[open.rows.length - 1]
    if (m) {
      const number = Number(m[3])
      const row: Row = { at, indent, number, cursor: m[2] !== undefined, text: m[4].trim(), more: [] }
      if (open && last && number === last.number + 1 && Math.abs(indent - last.indent) <= 2) {
        open.rows.push(row)
        open.end = at + 1
        return
      }
      open = { rows: [row], end: at + 1 }
      blocks.push(open)
      return
    }
    if (!open || !last) return
    if (isBlank(line)) return
    const submit = SUBMIT_RE.exec(line)
    if (submit && TICK_RE.test(last.text)) {
      open.rows.push({ at, indent: last.indent, number: last.number, cursor: submit[1] !== undefined, text: submit[2], more: [], submit: true })
      open.end = at + 1
      return
    }
    // Deeper than the row's number: its wrap, its description, its hint.
    if (line.search(/\S/) > last.indent + 1) {
      last.more.push(line.trim())
      open.end = at + 1
      return
    }
    open = null
  })
  return blocks
}

/** A row's label and the line under it, hints out. */
function optionOf(row: Row, key: string): WaitOption {
  const tick = TICK_RE.exec(row.text)
  const [head, ...tail] = (tick ? tick[2] : row.text).split(' · ')
  const extra = [...(tail.length ? [tail.join(' · ')] : []), ...row.more].map((l) => l.replace(HINT_RE, '').trim()).filter((l) => l !== '' && !HINT_LINE_RE.test(l))
  // A wrapped label goes on in lower case; a description starts a sentence.
  const wraps = extra.length > 0 && /^[a-z(`]/.test(extra[0]) && row.more.length > 0 && tail.length === 0
  const label = (wraps ? `${head} ${extra[0]}` : head).replace(HINT_RE, '').trim()
  const rest = wraps ? extra.slice(1) : extra
  const option: WaitOption = { key, label, detail: rest.length ? joined(rest) : null }
  return tick ? { ...option, role: 'toggle', checked: tick[1] !== ' ' } : option
}

/** The question: the topmost line asking something in the region over the rows, cut at its last "?". */
function questionOver(lines: readonly string[], top: number): { text: string; at: number } | null {
  let found: { text: string; at: number } | null = null
  for (let at = top - 1; at >= Math.max(0, top - QUESTION_REACH); at -= 1) {
    const line = lines[at]
    if (STOP_RE.test(line)) break
    if (/[?？]/.test(line)) found = { text: line.trim(), at }
  }
  if (!found) return null
  let text = found.text.slice(0, Math.max(found.text.lastIndexOf('?'), found.text.lastIndexOf('？')) + 1)
  // A question the pane wrapped: its first half sits above, unfinished.
  for (let at = found.at - 1, n = 0; at >= 0 && n < 2; at -= 1, n += 1) {
    const above = lines[at].trim()
    if (above === '' || STOP_RE.test(lines[at]) || /[.?!:]$/.test(above)) break
    text = `${above} ${text}`
  }
  return { text, at: found.at }
}

/** The tool's tab row over the rows, if it has one. */
function tabsOver(lines: readonly string[], top: number): string | null {
  return lines.slice(Math.max(0, top - TOOL_QUESTION_REACH - 4), top).findLast((l) => TABS_RE.test(l)) ?? null
}

/** The question tool's head over the rows (2.1.358), and what it says. */
interface AskHead {
  readonly at: number
  /** "Ask · Color": the one question's heading. */
  readonly heading: string | null
  readonly steps: { readonly done: number; readonly total: number } | null
}

function askHeadOver(lines: readonly string[], top: number): AskHead | null {
  const from = Math.max(0, top - TOOL_QUESTION_REACH - 4)
  const at = lines.slice(from, top).findLastIndex((l) => ASK_HEAD_RE.test(l)) + from
  if (at < from || lines.slice(at + 1, top).some((l) => ENTRY_RE.test(l))) return null
  const m = ASK_HEAD_RE.exec(lines[at])
  if (m?.[1]) return { at, heading: m[1].trim(), steps: null }
  // A narrow pane wraps the tabs: they end at Submit.
  const cells: string[] = []
  for (const line of [m?.[2] ?? '', ...lines.slice(at + 1, top)]) {
    const row = line.trim().split(/\s{2,}/).filter((cell) => cell !== '')
    const end = row.indexOf('Submit')
    cells.push(...(end < 0 ? row : row.slice(0, end)))
    if (end >= 0) return { at, heading: null, steps: { done: cells.filter((cell) => /[✔✓]$/.test(cell)).length, total: cells.length } }
  }
  return null
}

/** That tool's review: "Color:  Teal", a line per question, over "Submit answers". */
function askReview(lines: readonly string[], from: number, top: number): WaitReview[] {
  return lines.slice(from + 1, top).filter((l) => !isBlank(l)).reduce<WaitReview[]>((all, line) => {
    const m = /^\s*(\S.*?):\s{2,}(\S.*)$/.exec(line)
    if (m) return [...all, { question: m[1], answer: m[2].trim() }]
    const last = all.at(-1)
    return last ? [...all.slice(0, -1), { ...last, answer: joined([last.answer, line.trim()]) }] : all
  }, [])
}

/** A question tool's question: all of it, its quote bar out, whatever it ends in. */
function toolQuestion(lines: readonly string[], top: number): { text: string; at: number } | null {
  const said: string[] = []
  let at = top
  for (let i = top - 1; i >= Math.max(0, top - TOOL_QUESTION_REACH); i -= 1) {
    const line = lines[i]
    // A narrow pane's tab row has no ← ☐ →: "Ask  color  size", then "Submit" alone.
    if (TABS_RE.test(line) || ASK_HEAD_RE.test(line) || STOP_RE.test(line) || SUBMIT_RE.test(line)) break
    if (isBlank(line)) continue
    said.unshift(line.replace(QUOTE_RE, '').trim())
    at = i
  }
  return said.length ? { text: joined(said), at } : null
}

/** The Review tab: its question is the last line over the rows, the answers above it. */
function reviewOver(lines: readonly string[], top: number): { asked: { text: string; at: number }; review: WaitReview[] } | null {
  const from = lines.slice(0, top).findLastIndex((l) => /^\s*review your answers\s*$/i.test(l))
  if (from < 0) return null
  const askAt = lines.slice(0, top).findLastIndex((l) => !isBlank(l))
  if (askAt <= from) return null
  const review: WaitReview[] = []
  let question: string[] = []
  for (const line of lines.slice(from + 1, askAt)) {
    const text = line.trim()
    if (text === '') continue
    if (text.startsWith('→')) {
      review.push({ question: joined(question), answer: text.replace(/^→\s*/, '') })
      question = []
      continue
    }
    question = [...question, text.replace(/^[●•]\s*/, '')]
  }
  return { asked: { text: lines[askAt].trim(), at: askAt }, review }
}

/** The plain heading over the rows when nothing asks ("☐ Color"). */
const headingOver = (lines: readonly string[], top: number): string | null => {
  for (let at = top - 1; at >= Math.max(0, top - 3); at -= 1) {
    const line = lines[at]
    if (isBlank(line)) continue
    if (HEADING_RE.test(line)) return line.replace(HEADING_RE, '').trim()
    return STOP_RE.test(line) ? null : line.trim()
  }
  return null
}

/** A question tool's menu (its ☐ heading over the rows): its "No" is an answer, not the TUI's Esc. */
const askedByTool = (lines: readonly string[], top: number, after: readonly string[]): boolean =>
  lines.slice(Math.max(0, top - 4), top).some((l) => HEADING_RE.test(l)) || after.some((l) => /enter to select/i.test(l))

/** What the question is about: Claude's tool box, Codex's command, a question tool's heading. */
function subOver(lines: readonly string[], question: number, top: number, whole: string): string | null {
  const from = lines.slice(0, question).findLastIndex((l) => ENTRY_RE.test(l)) + 1
  const region = lines.slice(from, question)
  const headAt = region.findIndex((l) => TOOL_HEADS[l.trim().toLowerCase()] !== undefined)
  if (headAt >= 0) {
    const word = TOOL_HEADS[region[headAt].trim().toLowerCase()]
    const after = region.slice(headAt + 1)
    const ruled = after.findIndex((l) => RULE_RE.test(l))
    const body = ruled >= 0 ? after.slice(ruled + 1) : []
    const end = body.findIndex((l) => RULE_RE.test(l))
    const inner = end >= 0 ? body.slice(0, end) : body
    if (word === 'Bash') {
      const command = inner.find((l) => !isBlank(l))
      return command ? `Bash · ${command.replace(QUOTE_RE, '').trim()}` : 'Bash'
    }
    const file = after.find((l) => !isBlank(l) && !RULE_RE.test(l))
    const plus = inner.filter((l) => /^\s*\d+\s+\+/.test(l)).length
    const minus = inner.filter((l) => /^\s*\d+\s+-/.test(l)).length
    const counts = plus + minus > 0 ? ` · +${plus} −${minus}` : ''
    return `${word}${file && ruled !== 0 ? ` · ${file.trim()}` : ''}${counts}`
  }
  const between = lines.slice(question + 1, top)
  const command = between.find((l) => /^\s*\$\s+\S/.test(l))
  if (command) return command.trim()
  if (/\bplan\b/i.test(whole)) return 'Plan'
  const heading = lines.slice(Math.max(0, question - 3), question).reverse().find((l) => HEADING_RE.test(l))
  return heading ? heading.replace(HEADING_RE, '').trim() || null : null
}

function menuOf(lines: readonly string[]): WaitChoice | null {
  const block = blocksOf(lines).at(-1)
  if (!block || block.rows.length < 2 || block.rows[0].number !== 1) return null
  const after = lines.slice(block.end).filter((l) => !isBlank(l))
  if (after.length > MAX_AFTER) return null
  const cursors = block.rows.flatMap((r, i) => (r.cursor ? [i] : []))
  const cursor = cursors.length === 1 ? cursors[0] : null
  if (cursor === null && !after.some((l) => FOOTER_RE.test(l))) return null

  const top = block.rows[0].at
  const tabs = tabsOver(lines, top)
  const head = askHeadOver(lines, top)
  const tool = tabs !== null || head !== null || askedByTool(lines, top, after)
  const reviewed = head && REVIEW_ROW_RE.test(block.rows[0].text)
    ? { asked: { text: 'Ready to submit your answers?', at: top }, review: askReview(lines, head.at, top) }
    : tool ? reviewOver(lines, top) : null
  const asked = reviewed?.asked ?? (tool ? toolQuestion(lines, top) : null) ?? questionOver(lines, top)
  // A cursor and no menu footer: only a real question makes it a menu (a
  // prompt echo "❯ 1. rename foo" is a cursor-looking row too).
  const footed = after.some((l) => FOOTER_RE.test(l))
  if (!footed && !asked) return null
  const question = asked?.text ?? headingOver(lines, top)
  if (!question) return null
  const options = withRoles(block.rows.map((row) => (row.submit ? { key: '', label: row.text, detail: null, role: 'submit' as const } : optionOf(row, String(row.number)))), tool, head !== null && !reviewed)
  const marked = block.rows.findIndex((r) => /\(esc\)\s*$/i.test(r.text))
  // Claude's "No" and "Tell Claude what to change" ARE its Esc (measured on
  // 2.1.316: either one rejects and hands the prompt back to be typed in).
  const escByWord = tool ? -1 : options.map((o) => ESC_LABEL_RE.test(o.label)).lastIndexOf(true)
  const escIndex = marked >= 0 ? marked : escByWord >= 0 ? escByWord : null
  const sub = head ? head.heading : asked ? subOver(lines, asked.at, top, lines[asked.at]) : subOver(lines, top, top, question)
  const steps = tabs === null ? (head?.steps ?? null) : { done: (tabs.match(/☒/g) ?? []).length, total: (tabs.match(/[☐☒]/g) ?? []).length }
  return {
    kind: 'menu',
    question,
    sub: sub === question ? null : sub,
    options,
    cursor,
    escIndex,
    ...(steps ? { steps } : {}),
    ...(reviewed ? { review: reviewed.review } : {})
  }
}

/** A question tool's last rows: the row to type in stands before Submit or the chat row, whatever words it holds; with neither, it is the last (typed). */
function withRoles(options: readonly WaitOption[], tool: boolean, typedLast: boolean): WaitOption[] {
  if (!tool) return [...options]
  const chat = options.findIndex((o) => CHAT_RE.test(o.label))
  const submit = options.findIndex((o) => o.role === 'submit')
  const end = submit >= 0 ? submit : chat
  const typed = end > 0 ? end - 1 : typedLast ? options.length - 1 : options.findIndex((o) => TYPE_RE.test(o.label))
  return options.map((option, i) => (i === chat ? { ...option, role: 'chat' } : i === typed ? { ...option, role: 'type' } : option))
}

function confirmOf(lines: readonly string[]): WaitChoice | null {
  const shown = lines.map((l, at) => ({ l, at })).filter(({ l }) => !isBlank(l))
  const last = shown.at(-1)
  if (!last) return null
  const m = YN_RE.exec(last.l.trim())
  if (!m) return null
  const asked = m[1].trim().replace(/[?:]$/, '').trim()
  const question = asked ? `${asked}?` : 'Go ahead?'
  const yes = m[2]
  const no = m[3]
  const cursor = no === undefined ? 0 : yes === 'Y' && no === 'n' ? 0 : yes === 'y' && no === 'N' ? 1 : null
  const above = shown.at(-2)?.l.trim() ?? null
  return {
    kind: 'yn',
    question,
    sub: above && !OPTION_RE.test(above) ? above : null,
    options: [
      { key: 'y', label: 'Yes', detail: null },
      { key: 'n', label: 'No', detail: null }
    ],
    cursor,
    escIndex: null
  }
}

/** The menu a waiting turn's lines show, or null. */
export function parseWaitChoice(lines: readonly string[]): WaitChoice | null {
  return menuOf(lines) ?? confirmOf(lines) ?? cursorMenuOf(lines)
}

/**
 * A selector with UNNUMBERED rows: Devin CLI 3000.14 draws the row under its
 * cursor as `❭ Allow  Write(<dir>)`, the others indented to the same column,
 * and under them `↑↓ select · ↵ confirm · esc cancel` (read off a real
 * approval, 2026-11-26). Its rows have no digit, so an answer is arrows from
 * the cursor and Enter (rowKeys, key ''). The footer is required: rows alone
 * are any list in a reply.
 */
const CURSOR_ROW_RE = /^(\s*)❭\s+(\S.*)$/
const CURSOR_FOOTER_RE = /↑↓\s*select\b.*\besc\s+cancel\b/
/** Any of that selector's footers: the trust and onboarding dialogs end on "esc skip". */
const SELECT_FOOTER_RE = /↑↓\s*select\b.*\b(?:esc|↵)/
/** What the agent is doing, on the line over the rows: `⏺ Writing`, and what it names under it. */
const DOING_RE = /^\s*⏺\s+(\S.*)$/

function cursorBlockOf(lines: readonly string[]): { rows: { at: number; text: string; cursor: boolean }[]; footer: number } | null {
  const footer = lines.findLastIndex((line) => CURSOR_FOOTER_RE.test(line))
  if (footer < 0 || lines.slice(footer + 1).filter((l) => !isBlank(l)).length > MAX_AFTER) return null
  let at = footer - 1
  while (at >= 0 && isBlank(lines[at])) at -= 1
  const rows: { at: number; text: string; cursor: boolean }[] = []
  let column: number | null = null
  for (; at >= 0; at -= 1) {
    const line = lines[at]
    const cursor = CURSOR_ROW_RE.exec(line)
    const start = cursor ? cursor[1].length + line.slice(cursor[1].length).search(/[^❭\s]/) : line.search(/\S/)
    if (start < 0 || (column !== null && start !== column)) break
    if (!cursor && start < 1) break
    column = start
    rows.unshift({ at, text: (cursor ? cursor[2] : line.trim()).replace(/\s{2,}/g, ' '), cursor: cursor !== null })
  }
  return rows.length >= 2 && rows.filter((r) => r.cursor).length === 1 ? { rows, footer } : null
}

function cursorMenuOf(lines: readonly string[]): WaitChoice | null {
  const block = cursorBlockOf(lines)
  if (!block) return null
  const top = block.rows[0].at
  const doing = lines.slice(Math.max(0, top - 6), top).findLastIndex((line) => DOING_RE.test(line))
  const doingAt = doing < 0 ? -1 : Math.max(0, top - 6) + doing
  const what = doingAt < 0 ? [] : [DOING_RE.exec(lines[doingAt])?.[1] ?? '', ...lines.slice(doingAt + 1, top).map((l) => l.trim()).filter((l) => l !== '' && !/^[└│├]/.test(l))]
  const options: WaitOption[] = block.rows.map((row) => ({ key: '', label: row.text, detail: null }))
  const deny = options.findIndex((o) => /^deny\b/i.test(o.label))
  return {
    kind: 'menu',
    // The first row says what is allowed ("Allow Write(/w)"): asked, it is the question.
    question: `${options[0].label}?`,
    sub: what.length > 0 ? what.join(' ') : null,
    options,
    cursor: block.rows.findIndex((r) => r.cursor),
    escIndex: deny >= 0 ? deny : null
  }
}

/**
 * The TUI's own width: the rule nearest over the menu's last row. A pane once
 * wider keeps old text right of what the TUI redraws, and it would read as part
 * of the rows; older rules further up may be of another width altogether.
 */
function frameWidth(lines: readonly string[]): number | null {
  const lastRow = lines.findLastIndex((l) => OPTION_RE.test(l))
  const rule = (lastRow < 0 ? lines : lines.slice(0, lastRow + 1)).findLast((l) => FRAME_RE.test(l)) ?? lines.findLast((l) => FRAME_RE.test(l))
  return rule ? (FRAME_RE.exec(rule)?.[0].length ?? null) : null
}

/**
 * The menu a whole screen shows (the tracker's viewport, a pane read): its
 * last lines, cut to the TUI's frame. Null when it shows none.
 */
export function waitChoiceOfScreen(screen: string): WaitChoice | null {
  const behind = menuBehindDraft(screen)
  if (behind !== null) {
    const choice = waitChoiceOfScreen(behind)
    // Drawn with no cursor; it stands on the first row once the draft is out of the way (measured).
    return choice && { ...choice, cursor: choice.cursor ?? 0 }
  }
  const asked = toolChoiceOfScreen(screen)
  if (asked) return asked
  const choice = parseWaitChoice(screenLines(screen))
  return choice && withAbout(choice, screen)
}

/** Claude's foot of a question it draws over a half-written message (2.1.358). */
const BEHIND_DRAFT_RE = /^\s*send or clear your message to answer\b/i
/** Its foot for a second or so once the box is free, before it takes keys; the box is empty by then. */
const IN_A_MOMENT_RE = /^\s*you can answer in a moment\b/i

/**
 * A question drawn over the person's own unsent words, as the screen would be without them; null when
 * there is none. It takes no key until they are sent, cleared or stashed (main/menu-answer.ts), its rows
 * have no cursor, and the box stands under it: read as it is, it was no menu, and the question was
 * hidden from its person by their own draft (2026-12-25). Only over a box with words in it: a reply may quote that line.
 */
export function menuBehindDraft(screen: string): string | null {
  const lines = stripTermNoise(screen).split('\n').map((line) => line.trimEnd())
  const foot = lines.findLastIndex((line) => BEHIND_DRAFT_RE.test(line) || IN_A_MOMENT_RE.test(line))
  if (foot < 0) return null
  const under = lines.slice(foot + 1)
  // The foot may wrap once or end with the panel's bottom edge. Find the rule by the box itself.
  const box = IN_A_MOMENT_RE.test(lines[foot]) ? /^\s*[❯>]/ : /^\s*[❯>]\s*\S/
  const rule = under.slice(0, 3).findIndex((line, i) => FRAME_RE.test(line) && box.test(under[i + 1] ?? ''))
  if (rule < 0) return null
  // Claude rules a question off from the transcript; what a reply says stands under its own ⏺.
  const top = lines.slice(0, foot).findLastIndex((line) => FRAME_RE.test(line))
  if (top < 0 || lines.slice(top, foot).some((line) => ENTRY_RE.test(line))) return null
  return [...lines.slice(0, foot), '  Esc to cancel'].join('\n')
}

/** Is it the draft that keeps the question from taking keys? Not in the moment after, when there is only to wait. */
export const draftHoldsMenu = (screen: string): boolean =>
  menuBehindDraft(screen) !== null && !stripTermNoise(screen).split('\n').some((line) => IN_A_MOMENT_RE.test(line))

/** A menu is up for its person: held, or behind their draft. Keys reach it only when it is held (menuHeldOnScreen). */
export const menuUpOnScreen = (screen: string): boolean => {
  if (menuHeldOnScreen(screen)) return true
  const behind = menuBehindDraft(screen)
  return behind !== null && menuHeldOnScreen(behind)
}

/** A question tool says what it asks in its question; a confirm has no box. */
const hasBox = (choice: WaitChoice): boolean => choice.kind === 'menu' && !choice.steps && !choice.review && !choice.options.some((o) => o.role)

/** The box over a permission's rows. An edit's title is its file, already in the sub. */
function withAbout(choice: WaitChoice, screen: string): WaitChoice {
  const about = hasBox(choice) ? aboutOfScreen(screen) : null
  if (!about) return choice
  return { ...choice, about: about.title && choice.sub?.includes(about.title) ? { ...about, title: null } : about }
}

function screenLines(screen: string): string[] {
  const lines = stripTermNoise(screen).split('\n').slice(-SCREEN_TAIL)
  const width = frameWidth(lines)
  const framed = width === null ? lines : lines.map((line) => clipped(line, width))
  return cleanTurnLines(framed.join('\n'))
}

/** Under the rows the transcript goes on, or the input box stands: the rows are history. */
const PAST_RE = /^\s*(?:[⏺●•]\s|[❯›>](?:\s|$))/
/** A plan's footer, which FOOTER_RE's words do not reach. */
const PLAN_FOOTER_RE = /ctrl\+g to edit/i

/**
 * Is a TUI holding a menu up? Sure enough to decide a turn's phase and to let
 * keys past the input box's guards, which the rows alone are not: a prompt echo
 * or a draft in the box itself ("❯ 1. a" under a question) reads as a menu. So
 * it takes what only a menu draws: its footer (wrapped in a narrow pane), its
 * tabs, its review. Rows without them leave the answer to the box's guards.
 */
export function menuHeldOnScreen(screen: string): boolean {
  if (toolChoiceOfScreen(screen)) return true
  const lines = screenLines(screen)
  const held = cursorBlockOf(lines)
  if (held && !lines.slice(held.footer + 1).some((line) => PAST_RE.test(line))) return true
  const block = blocksOf(lines).at(-1)
  const choice = menuOf(lines)
  if (!block || !choice) return false
  const under = lines.slice(block.end)
  if (under.some((line) => PAST_RE.test(line))) return false
  if (choice.steps || choice.review) return true
  const footer = under.map((line) => line.trim()).join(' ')
  return FOOTER_RE.test(footer) || PLAN_FOOTER_RE.test(footer)
}

/**
 * A selector's footer at the foot of the screen, whether or not its rows can be
 * read: Claude's folder-trust dialog has no numbers, so it is no WaitChoice, and
 * Enter there still answers it.
 */
export function dialogOnScreen(screen: string): boolean {
  return screenLines(screen).slice(-MAX_AFTER - 2).some((line) => FOOTER_RE.test(line) || SELECT_FOOTER_RE.test(line))
}

/**
 * Does a held menu ask something of the owner? Surer still, for a wait raised
 * from rest, which reopens a finished turn and rings: a picker they opened
 * themselves ("Select model") holds up rows and a footer too, and nothing always
 * names it. It asks nothing; a question ends in one, or comes from a question tool.
 */
export function menuAsksOnScreen(screen: string): boolean {
  if (!menuUpOnScreen(screen)) return false
  const choice = waitChoiceOfScreen(screen)
  if (!choice) return false
  if (choice.tool) return true
  return /[?？]/.test(choice.question) || choice.steps !== undefined || choice.review !== undefined || choice.options.some((o) => o.role === 'chat' || o.role === 'type')
}

const DOWN = '\x1b[B'
const UP = '\x1b[A'
const LEFT = '\x1b[D'
const RIGHT = '\x1b[C'
export const ESC = '\x1b'
/** What a menu takes from the tray: its own navigation, never a word or an Enter. */
export const MENU_KEYS: readonly string[] = [ESC, UP, DOWN, LEFT, RIGHT]

/** What is asked of a menu. The main process turns it into keys against the screen as it stands (main/menu-answer.ts). */
export type MenuAct =
  | { readonly kind: 'row'; readonly index: number }
  | { readonly kind: 'esc' }
  | { readonly kind: 'step'; readonly dir: -1 | 1 }
  | { readonly kind: 'words'; readonly text: string }
  | { readonly kind: 'key'; readonly seq: string }

const onWordsRow = (choice: WaitChoice): boolean => choice.cursor !== null && choice.options[choice.cursor]?.role === 'type'
/**
 * "Yes, and don't ask again for: cookrew note *": under its cursor the row is an
 * input, so a digit lands in the rule it saves (measured, 2.1.316).
 */
const RULE_ROW_RE = /^yes, and don.?t ask again/i
const isRuleRow = (option: WaitOption | undefined): boolean => RULE_ROW_RE.test(option?.label ?? '')
const onRuleRow = (choice: WaitChoice): boolean => choice.cursor !== null && isRuleRow(choice.options[choice.cursor])
const ticks = (choice: WaitChoice): boolean => choice.options.some((o) => o.role === 'toggle')

/**
 * What a row sends, one entry per write. Measured on Claude Code 2.1.316:
 * a digit takes a row at once, wherever the cursor is, but on the row to type
 * in a digit is a word, so from there rows are reached by arrows and Enter. In
 * a multi-select a digit on the words row only ticks it, and Submit has no
 * digit. A permission's rule row is an input too. Enter goes in a write of its
 * own: in one burst with arrows the TUI took the Enter on the row it started from.
 */
function rowKeys(choice: WaitChoice, index: number): string[] | null {
  const option = choice.options[index]
  if (!option) return null
  if (choice.tool) return toolRowKeys(choice, index)
  if (choice.kind === 'yn') return [`${option.key}\r`]
  const moved = (): string | null => {
    if (choice.cursor === null) return null
    const step = index - choice.cursor
    return (step > 0 ? DOWN : UP).repeat(Math.abs(step))
  }
  const thenEnter = (): string[] | null => {
    const moves = moved()
    if (moves === null) return null
    return moves ? [moves, '\r'] : ['\r']
  }
  if (option.role === 'type') {
    if (index === choice.cursor) return []
    if (!ticks(choice)) return [option.key]
    const moves = moved()
    return moves === null ? null : [moves]
  }
  if (option.role === 'submit' || onWordsRow(choice) || onRuleRow(choice) || isRuleRow(option) || option.key.length !== 1) return thenEnter()
  // The row's own number: an unnumbered Submit stands between rows.
  return [option.key]
}

/** Row words typed from the box go to: move there, clear what it holds, type them, Enter where that takes it. */
function wordsKeys(choice: WaitChoice, text: string): string[] | null {
  if (choice.tool) return toolWordsKeys(choice, text)
  const index = choice.options.findIndex((o) => o.role === 'type')
  const move = index < 0 ? null : rowKeys(choice, index)
  if (move === null) return null
  // Measured: words go in at the row's caret; Ctrl-E Ctrl-U empties it from any place.
  const clear = TYPE_RE.test(choice.options[index].label) ? [] : ['\x05\x15']
  // A multi-select's words tick their row, and Enter there would untick it.
  return [...move, ...clear, text, ...(ticks(choice) ? [] : ['\r'])]
}

/** The writes an act makes of this menu, in order; null when it cannot be done. */
export function answerKeys(choice: WaitChoice, act: MenuAct): string[] | null {
  if (act.kind === 'esc') return [ESC]
  if (act.kind === 'row') return rowKeys(choice, act.index)
  if (act.kind === 'words') return wordsKeys(choice, act.text)
  if (act.kind === 'key') return MENU_KEYS.includes(act.seq) ? [act.seq] : null
  if (choice.tool) return toolStepKeys(choice, act.dir)
  // On the words row ← → are the caret's: step off it first.
  const arrow = act.dir < 0 ? LEFT : RIGHT
  return onWordsRow(choice) ? [UP, arrow] : [arrow]
}

/** A row's keys as one string. */
export function choiceKeys(choice: WaitChoice, index: number): string | null {
  return rowKeys(choice, index)?.join('') ?? null
}

/**
 * The row a key pressed with the box empty answers: its digit, or a lower-case
 * y / n (a capital starts a sentence: "No, use pnpm" is words, not an answer).
 */
export function keyChoice(choice: WaitChoice, key: string): number | null {
  const at = choice.options.findIndex((o) => o.key === key)
  return at >= 0 ? at : null
}

/**
 * Which menu this is, ticks and typed words aside: what an answer names, so
 * the main process can refuse it if the screen has moved on (two quick ticks
 * are still the same menu).
 */
export function choiceId(choice: WaitChoice): string {
  return [choice.kind, choice.question, choice.sub ?? '', ...choice.options.map((o) => (o.role === 'type' ? '\u0001' : o.label))].join('\u0000')
}

/** One question, wherever its cursor stands: an answered one is known when it shows again. */
export function choiceSig(choice: WaitChoice): string {
  return [choice.kind, choice.question, choice.sub ?? '', ...choice.options.map((o) => `${o.checked ? '✓' : ''}${o.label}`)].join('\u0000')
}
