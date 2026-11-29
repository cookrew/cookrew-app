// ALMA THREAD → COOKREW TURNS: the pure half of the host's Alma sync
// (cli/host/alma.mjs drives it). Nothing here talks to Alma or to a file.
//
// A THREAD IS ROWS ON ITS ACTIVE PATH (Alma 0.4.1197, read off its bundled
// server): {id, message:{id, role, parts}, metadata, parentToolCallId,
// createdAt, updatedAt}. A user row opens a turn; the assistant rows after it
// are that turn. A subagent's rows carry `parentToolCallId` and are not the
// thread's; a notice (`threadNotice`, `personal`) and a compaction marker are
// not reply text. A generation's LAST assistant row carries
// `metadata.turnEndReason`, the provider's raw finish reason: a row still
// being written has none, which is what keeps a running turn open here.
//
// A COOKREW TRANSCRIPT IS WHAT THE SCREEN WAS GIVEN (shared/hosted-trace.ts).
// To pick a thread up again the host reads the transcript back into blocks,
// one per `user` record, each knowing the Alma row it is (`alma` on a synced
// user record, or a `bind` record for the card's own send) and what of its
// reply was already written.

const NOTICE = (meta) => meta.threadNotice === true || Boolean(meta.personal) || meta.isCompactionIndicator === true

const metaOf = (row) => ({ ...(row?.message?.metadata ?? {}), ...(row?.metadata ?? {}) })
const str = (value) => (typeof value === 'string' ? value : '')

function timeOf(...values) {
  for (const value of values) {
    const ms = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN
    if (Number.isFinite(ms)) return ms
  }
  return null
}

export const rowId = (row) => str(row?.id) || str(row?.message?.id)

/** A list body in any of the shapes Alma answers with. */
export const rowsOf = (body) => (Array.isArray(body) ? body : body?.data ?? body?.messages ?? [])

/** The prompt as a person reads it: its text, or what it carried when it had none. */
export function userText(message) {
  const parts = Array.isArray(message?.parts) ? message.parts : []
  const text = parts.filter((p) => p?.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('')
  if (text) return text
  if (typeof message?.content === 'string') return message.content
  const kinds = [...new Set(parts.map((p) => p?.type).filter((t) => typeof t === 'string' && t !== 'step-start'))]
  return kinds.length > 0 ? `[${kinds.join(', ')}]` : ''
}

/** Two prompts are the same prompt when only their spacing differs. */
export const sameText = (a, b) => str(a).replace(/\s+/g, ' ').trim() === str(b).replace(/\s+/g, ' ').trim()

/**
 * The thread's turns, in order. `offset` is where `rows` starts on the active
 * path, so each turn knows where its user row sits (the next read starts there).
 */
export function turnsOf(rows, offset = 0) {
  const turns = []
  let turn = null
  rows.forEach((row, at) => {
    const message = row?.message
    if (!message || row.parentToolCallId) return
    const meta = metaOf(row)
    if (message.role === 'user') {
      const id = rowId(row)
      if (!id || NOTICE(meta)) return
      const startedAt = timeOf(row.createdAt, row.timestamp, row.updatedAt)
      turn = { id, text: userText(message), automated: meta.automated === true, startedAt, lastAt: timeOf(row.updatedAt, row.createdAt, row.timestamp), offset: offset + at, rows: [], ids: new Set(), endReason: undefined }
      turns.push(turn)
      return
    }
    if (message.role !== 'assistant' || !turn) return
    // The LAST row decides: an earlier step's reason is not the turn's end.
    turn.endReason = typeof meta.turnEndReason === 'string' ? meta.turnEndReason : undefined
    turn.lastAt = Math.max(turn.lastAt ?? 0, timeOf(row.updatedAt, row.createdAt, row.timestamp) ?? 0) || turn.lastAt
    for (const id of [rowId(row), str(message.id)]) if (id) turn.ids.add(id)
    if (!NOTICE(meta)) turn.rows.push(row)
  })
  return turns
}

/** Alma's end words as ACP stop reasons, which hosted-trace.ts reads as outcomes. */
export function stopOfReason(reason) {
  const word = str(reason).toLowerCase()
  if (!word) return undefined
  if (word === 'error') return 'error'
  if (['abort', 'aborted', 'stopped', 'cancel', 'cancelled', 'canceled'].includes(word)) return 'cancelled'
  if (['length', 'max_tokens', 'max-tokens'].includes(word)) return 'max_tokens'
  if (['content-filter', 'content_filter', 'refusal'].includes(word)) return 'refusal'
  return 'end_turn'
}

/** What of a turn the screen was given: grows only, one string per kind (see `grown`). */
export function newCursor() {
  return { printed: { text: '', thoughts: '' }, tools: new Map() }
}

/** A transcript's records → its turns, each with what it already holds. */
export function transcriptBlocks(records) {
  const blocks = []
  let block = null
  for (const record of Array.isArray(records) ? records : []) {
    if (!record || typeof record.t !== 'string') continue
    if (record.t === 'user') {
      block = { text: str(record.text), alma: str(record.alma) || null, ended: false, cursor: newCursor() }
      blocks.push(block)
      continue
    }
    if (!block) continue
    const { cursor } = block
    if (record.t === 'bind') block.alma = block.alma ?? (str(record.alma) || null)
    else if (record.t === 'end') block.ended = true
    else if (record.t === 'reopen') block.ended = false
    else if (record.t === 'text' || record.t === 'thought' || record.t === 'tool') {
      // Content after an end: the turn was taken up again and is open once more.
      block.ended = false
      if (record.t === 'text') cursor.printed.text += str(record.text)
      else if (record.t === 'thought') cursor.printed.thoughts += str(record.text)
      else if (str(record.id)) cursor.tools.set(record.id, { done: false })
    } else if (record.t === 'tool_done') {
      const tool = cursor.tools.get(record.id)
      if (tool) tool.done = true
    }
  }
  return blocks
}

/**
 * Which transcript block each Alma turn already is: by the Alma id the block
 * names, else (a transcript written before ids) by its prompt, in order, each
 * block standing for one turn at most. Unmatched turns are the ones it lacks.
 */
export function alignTurns(turns, blocks) {
  const byId = new Map()
  blocks.forEach((block, at) => {
    if (block.alma && !byId.has(block.alma)) byId.set(block.alma, at)
  })
  const used = new Set()
  const matched = new Map()
  let floor = -1
  for (const turn of turns) {
    const known = byId.get(turn.id)
    if (known !== undefined) {
      matched.set(turn.id, known)
      used.add(known)
      continue
    }
    const at = blocks.findIndex((block, i) => i > floor && !block.alma && !used.has(i) && sameText(block.text, turn.text))
    if (at < 0) continue
    matched.set(turn.id, at)
    used.add(at)
    floor = at
  }
  return matched
}

function toolSummary(input) {
  if (!input || typeof input !== 'object') return ''
  const text = input.description ?? input.command ?? input.file_path ?? input.path ?? Object.values(input).find((v) => typeof v === 'string') ?? ''
  const one = String(text).split('\n')[0]
  return one.length > 100 ? `${one.slice(0, 99)}…` : one
}

/** One kind of part across a turn's assistant rows, joined: the turn is the unit that only ever grows. */
function turnText(rows, type) {
  return rows
    .flatMap((row) => row.message.parts ?? [])
    .filter((p) => p?.type === type && typeof p.text === 'string')
    .map((p) => p.text)
    .join('')
}

function outputText(output) {
  if (typeof output === 'string') return output
  if (output && typeof output === 'object') {
    const stdout = typeof output.stdout === 'string' ? output.stdout : ''
    const stderr = typeof output.stderr === 'string' ? output.stderr : ''
    return (stdout || stderr || JSON.stringify(output)).trim()
  }
  return ''
}

/**
 * What lies past what the screen has, or '' when nothing does.
 *
 * THE CURSOR ONLY MOVES FORWARD, and that is the whole point. Alma's message
 * list is a VIEW of a turn being rebuilt, and it flickers: the newest message
 * is there, then gone for a poll while the next step is written, then back
 * with the same text. A cursor assigned `text` unconditionally follows it down
 * and the same tail is printed again on the way back up — 1469 characters of
 * a reply, once every 400ms, which is what a card showed after the first fix
 * for this (owner, 2026-11-28). A shorter view therefore changes nothing, and
 * a rewrite that runs longer than what was printed (a regenerate) is taken
 * silently: it becomes the new truth without being said twice.
 */
function grown(cursor, kind, text) {
  const printed = cursor.printed[kind]
  if (text.length <= printed.length) return ''
  if (!text.startsWith(printed)) {
    cursor.printed[kind] = text
    return ''
  }
  cursor.printed[kind] = text
  return text.slice(printed.length)
}

const toolParts = (rows) => rows.flatMap((row) => row.message.parts ?? []).filter((p) => typeof p?.type === 'string' && p.type.startsWith('tool-'))
const toolIdOf = (part, ordinal) => part.toolCallId ?? part.id ?? `#${ordinal}`
const toolFinished = (part) => part.state === 'output-available' || part.state === 'output-error'

/** Would drawing this turn say anything the cursor has not said? */
export function hasGrowth(turn, cursor) {
  for (const [kind, type] of [['text', 'text'], ['thoughts', 'reasoning']]) {
    const text = turnText(turn.rows, type)
    if (text.length > cursor.printed[kind].length && text.startsWith(cursor.printed[kind])) return true
  }
  return toolParts(turn.rows).some((part, ordinal) => {
    const drawn = cursor.tools.get(toolIdOf(part, ordinal))
    return !drawn || (!drawn.done && toolFinished(part))
  })
}

/**
 * New since the cursor, as the host's events (`at`: the time to record, for
 * history; live drawing leaves it to the host's clock).
 *
 * ALMA REBUILDS THE REPLY WHILE IT STREAMS — and a turn is not one message but
 * one per step. Each poll can hand back a message with a fresh id carrying the
 * text so far, and the next step's message carries another text part beside
 * it. So nothing here is compared by message id, and nothing is counted per
 * part either: the comparison is THE TURN as one string — every assistant
 * message of the turn, joined — and only what lies past what the screen
 * already has goes out.
 *
 * Both earlier readings printed the reply again, hundreds of times: keyed by
 * message id, a rebuilt message was a stranger on every 400ms poll; keyed by
 * part kind, a second text part advanced a cursor the first part rewound, so
 * every poll re-emitted the tail — a card showed "nd the card itself.with the
 * full path as its tooltip." a thousand times until the turn ended.
 */
export function drawTurn(turn, cursor, events, at) {
  const last = turn.rows.at(-1)
  const lastId = str(last?.message?.id) || rowId(last)
  const reply = grown(cursor, 'text', turnText(turn.rows, 'text'))
  if (reply.trim()) events.text?.(lastId, reply, at)
  const thought = grown(cursor, 'thoughts', turnText(turn.rows, 'reasoning'))
  if (thought.trim()) events.thought?.(lastId, thought, at)
  // A tool is drawn once, whether its part arrives in a new message or in a
  // rebuilt one; parts with no id of their own are told apart by their order.
  toolParts(turn.rows).forEach((part, ordinal) => {
    const id = toolIdOf(part, ordinal)
    let drawn = cursor.tools.get(id)
    if (!drawn) {
      drawn = { done: false }
      cursor.tools.set(id, drawn)
      events.tool?.(id, part.type.slice(5), toolSummary(part.input), null, at)
    }
    if (!drawn.done && toolFinished(part)) {
      drawn.done = true
      events.toolDone?.(id, part.state === 'output-error' ? 'failed' : 'completed', outputText(part.output), at)
    }
  })
}
