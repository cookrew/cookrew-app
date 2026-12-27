// THE BOARD'S RULES: one pure fold from (document, command) to (document,
// result). Every command is "Name: verb words", the name before the first
// colon, so a single input's value says who did what.
//
// Kinds (a role decides its kind; anyone who never joined is an executor):
//   coordinator  — does not take the owner's tasks; owns one lane (test or
//                  release) and follows finished work into it, or reopens it.
//   orchestrator — splits its line into children, assigns them, sums up.
//   executor     — takes a line, does it, marks it done.

export const KINDS = ['coordinator', 'orchestrator', 'executor']
export const LANES = ['test', 'release']
export const VERBS = ['claim', 'release', 'edit', 'done', 'sub', 'assign', 'follow', 'reopen', 'wait', 'resume', 'review', 'accept']
/** How many artifacts a line keeps (the newest). */
export const MAX_ARTIFACTS = 6
const MAX_TEXT = 160
/** How many unfinished lines a board holds. Finished lines stay on the sheet and do not count. */
const MAX_LINES = 500
const MAX_LOG = 80

export const emptyDoc = () => ({ rev: 0, next: 1, lines: [], roster: {}, log: [], last: null })

const oneLine = (text) => String(text).replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)

/**
 * "Name: rest" → {name, rest}; the name is at most 32 characters, with no colon.
 * Split at the first colon, of either width: the name is what stands before it, without the
 * spaces around it, and has no line break in it.
 */
export function splitCommand(value) {
  const text = String(value)
  const at = text.search(/[:：]/)
  if (at < 0) return null
  const name = text.slice(0, at).trim()
  if (!name || name.length > 32 || name.includes('\n')) return null
  return { name, rest: text.slice(at + 1).trim() }
}

const kindOf = (doc, name) => doc.roster[name]?.kind ?? 'executor'
const laneOf = (doc, name) => doc.roster[name]?.lane ?? null

const ok = (msg, line = null) => ({ ok: true, code: 200, msg, line })
const no = (code, msg, line = null) => ({ ok: false, code, msg, line })

/** The document after a command, logged either way: a refusal says why where the agent reads. */
function record(doc, by, result, now, patch = {}, via = null) {
  const entry = { at: now, by, ok: result.ok, code: result.code, msg: result.msg, line: result.line, via }
  return {
    ...doc,
    ...patch,
    rev: doc.rev + 1,
    log: [entry, ...doc.log].slice(0, MAX_LOG),
    last: entry
  }
}

/** A name as the board's grammar holds it (src/main/todo-board.ts · boardName). */
const asName = (name) => String(name).replace(/[:：\s]+/g, ' ').trim().slice(0, 32).trimEnd()

/**
 * An agent's new name on the lines it holds, the lines it finished (reopen gives those back
 * to it) and its kind: those written down with its card's id, and no others. Several agents
 * wear one stand-in name in turn ("Agent (5)"), and whose a line without an id was is a guess.
 * The same document when nothing here is its own.
 */
export function renameAgent(doc, id, was, name) {
  const from = asName(was)
  const to = asName(name)
  if (!id || !from || !to || from === to) return doc
  const holds = (l) => l.claim === from && l.claimId === id
  const did = (l) => l.doneBy === from && l.doneById === id
  const joined = Object.hasOwn(doc.roster, from) && doc.roster[from].id === id
  if (!joined && !doc.lines.some((l) => holds(l) || did(l))) return doc
  const { [from]: entry, ...others } = doc.roster
  return {
    ...doc,
    rev: doc.rev + 1,
    roster: joined ? { ...others, [to]: entry } : doc.roster,
    lines: doc.lines.map((l) => (holds(l) || did(l) ? { ...l, claim: holds(l) ? to : l.claim, doneBy: did(l) ? to : l.doneBy } : l))
  }
}

const withLine = (lines, id, change) => lines.map((l) => (l.id === id ? { ...l, ...change } : l))

function newLine(doc, fields) {
  const line = { id: `L${doc.next}`, text: '', lane: 'work', parent: null, for: null, claim: null, status: 'open', by: null, via: null, result: null, doneBy: null, note: null, ...fields }
  return { line, next: doc.next + 1 }
}

function join(doc, who, rest, idOf) {
  const [kind, lane] = rest.toLowerCase().split(/\s+/)
  if (!KINDS.includes(kind)) return { result: no(400, `kind must be one of ${KINDS.join(', ')}`) }
  if (kind === 'coordinator' && !LANES.includes(lane)) return { result: no(400, 'a coordinator names its lane: test or release') }
  const roster = { ...doc.roster, [who]: { kind, lane: kind === 'coordinator' ? lane : null, ...(idOf(who) ? { id: idOf(who) } : {}) } }
  return { patch: { roster }, result: ok(`${who} joined as ${kind}${kind === 'coordinator' ? ` (${lane})` : ''}`) }
}

function add(doc, who, rest, via, idOf, owner) {
  const text = oneLine(rest)
  if (!text) return { result: no(400, 'write the TODO after the colon') }
  // The person's own task (the `owner` mark below): a line nobody holds yet, to be given to an agent.
  if (owner) {
    if (doc.lines.filter((l) => l.status !== 'done').length >= MAX_LINES) return { result: no(409, 'this board is full: 500 lines are not done') }
    const { line, next } = newLine(doc, { text, by: who })
    return { patch: { lines: [...doc.lines, line], next }, result: ok(`${who} added ${line.id}`, line.id) }
  }
  // The agent's own words take over the line Cookrew added for its turn (an
  // agent slower than Cookrew's 20 s): one line per task, never two.
  const auto = via ? null : doc.lines.find((l) => l.claim === who && (!l.claimId || !idOf(who) || l.claimId === idOf(who)) && l.via === 'cookrew' && l.lane === 'work' && l.status !== 'done')
  if (auto) {
    return { patch: { lines: withLine(doc.lines, auto.id, { text, via: null, localOnly: true, by: who }) }, result: ok(`${who} took over ${auto.id}`, auto.id) }
  }
  if (doc.lines.filter((l) => l.status !== 'done').length >= MAX_LINES) return { result: no(409, 'this board is full: 500 lines are not done') }
  const coordinator = kindOf(doc, who) === 'coordinator'
  const { line, next } = newLine(doc, { text, lane: coordinator ? laneOf(doc, who) : 'work', claim: who, claimId: idOf(who), status: 'doing', by: who, via })
  return { patch: { lines: [...doc.lines, line], next }, result: ok(`${who} added and holds ${line.id}`, line.id) }
}

function claimRefusal(doc, who, line) {
  const kind = kindOf(doc, who)
  if (line.status === 'done') return no(409, `${line.id} is done; reopen it first`, line.id)
  if (line.claim && line.claim !== who) return no(409, `${line.id} is held by ${line.claim}`, line.id)
  if (line.lane === 'work' && kind === 'coordinator') return no(403, 'a coordinator does not take work lines; follow finished ones into your lane', line.id)
  if (line.lane !== 'work' && !(kind === 'coordinator' && laneOf(doc, who) === line.lane)) return no(403, `the ${line.lane} lane belongs to its coordinator`, line.id)
  return null
}

function lineOp(doc, who, id, rest, crew, idOf, owner) {
  const line = doc.lines.find((l) => l.id === id)
  if (!line) return { result: no(404, `no line ${id}`) }
  const [verbWord, ...words] = rest.split(/\s+/)
  const verb = (verbWord ?? '').toLowerCase()
  const arg = oneLine(words.join(' '))
  const kind = kindOf(doc, who)
  const holds = line.claim === who
  const notHeld = no(403, line.claim ? `${id} is held by ${line.claim}` : `${id} is not held by you; claim it first`, id)
  const children = doc.lines.filter((l) => l.parent === id)
  const parent = line.parent ? doc.lines.find((l) => l.id === line.parent) : null

  switch (verb) {
    case 'claim': {
      const refused = claimRefusal(doc, who, line)
      if (refused) return { result: refused }
      // Retries are no-ops, so a fill sent twice never changes a line.
      if (line.claim === who && (line.claimId || !idOf(who))) return { result: ok(`${who} already holds ${id}`, id) }
      if (line.claim === who) return { patch: { lines: withLine(doc.lines, id, { claimId: idOf(who) }) }, result: ok(`${who} already holds ${id}`, id) }
      return { patch: { lines: withLine(doc.lines, id, { claim: who, claimId: idOf(who), status: 'doing' }) }, result: ok(`${who} holds ${id}`, id) }
    }
    case 'release':
      if (!holds) {
        if (!line.claim && line.status !== 'done') return { result: ok(`${id} is already open`, id) }
        return { result: notHeld }
      }
      return { patch: { lines: withLine(doc.lines, id, { claim: null, claimId: null, status: 'open' }) }, result: ok(`${who} let go of ${id}`, id) }
    case 'edit':
      if (!holds) return { result: notHeld }
      if (!arg) return { result: no(400, 'edit takes the new words', id) }
      return { patch: { lines: withLine(doc.lines, id, { text: arg }) }, result: ok(`${who} reworded ${id}`, id) }
    case 'wait':
      if (!holds) return { result: notHeld }
      if (line.status === 'done') return { result: no(409, `${id} is done`, id) }
      if (line.status === 'waiting') return { result: ok(`${who} is already waiting on ${id}`, id) }
      return { patch: { lines: withLine(doc.lines, id, { status: 'waiting', note: arg ? `waiting: ${arg}` : 'waiting' }) }, result: ok(`${who} is waiting on ${id}`, id) }
    case 'resume':
      if (!holds) return { result: notHeld }
      if (line.status === 'doing') return { result: ok(`${who} is already back on ${id}`, id) }
      if (line.status !== 'waiting' && line.status !== 'review') return { result: no(409, `${id} is not waiting`, id) }
      return { patch: { lines: withLine(doc.lines, id, { status: 'doing', note: null }) }, result: ok(`${who} is back on ${id}`, id) }
    case 'done': {
      // A retried done is the same done; a result it did not carry can still land.
      if (line.status === 'done' && line.doneBy === who) {
        if (arg && !line.result) return { patch: { lines: withLine(doc.lines, id, { result: arg }) }, result: ok(`${who} had finished ${id}; the result is kept`, id) }
        return { result: ok(`${who} had already finished ${id}`, id) }
      }
      if (!holds) return { result: notHeld }
      const open = children.filter((c) => c.status !== 'done')
      if (open.length) return { result: no(409, `${id} has ${open.length} open: ${open.map((c) => c.id).join(', ')}`, id) }
      return { patch: { lines: withLine(doc.lines, id, { status: 'done', claim: null, claimId: null, doneBy: who, doneById: line.claimId ?? idOf(who), result: arg || null, note: null }) }, result: ok(`${who} finished ${id}`, id) }
    }
    // FOR REVIEW (owner 12-08: 「agent做完并没有让他闭环，或者交给人/agent去处理」): the holder's
    // turn ended and what it did waits for someone to look. The person, or a
    // coordinator, accepts it (done, in the holder's name) or reopens it (back to
    // the holder, with why); the holder's next turn takes it back (resume).
    case 'review': {
      if (!holds) return { result: notHeld }
      if (line.status === 'done') return { result: no(409, `${id} is done`, id) }
      const result = arg || line.result
      if (line.status === 'review' && result === line.result) return { result: ok(`${id} is already for review`, id) }
      return { patch: { lines: withLine(doc.lines, id, { status: 'review', result: result || null, note: null }) }, result: ok(`${who} put ${id} up for review`, id) }
    }
    case 'accept': {
      if (line.status === 'done') return { result: ok(`${id} is already done`, id) }
      if (line.status !== 'review') return { result: no(409, `${id} is not for review`, id) }
      const open = children.filter((c) => c.status !== 'done')
      if (open.length) return { result: no(409, `${id} has ${open.length} open: ${open.map((c) => c.id).join(', ')}`, id) }
      return {
        patch: { lines: withLine(doc.lines, id, { status: 'done', claim: null, claimId: null, doneBy: line.claim ?? who, doneById: line.claimId ?? null, result: arg || line.result || null, note: `accepted by ${who}` }) },
        result: ok(`${who} accepted ${id}`, id)
      }
    }
    case 'sub': {
      if (!holds) return { result: notHeld }
      if (line.parent) return { result: no(400, 'split a top line; a child does not split again', id) }
      if (!arg) return { result: no(400, 'sub takes the child line', id) }
      const made = newLine(doc, { text: arg, lane: line.lane, parent: id, by: who, localOnly: line.localOnly || line.via === 'cookrew' })
      return { patch: { lines: [...doc.lines, made.line], next: made.next }, result: ok(`${who} split ${made.line.id} from ${id}`, made.line.id) }
    }
    case 'assign': {
      // The person gives any line that is free to any agent (the `owner` mark); an agent only its own children.
      if (!owner && (!parent || parent.claim !== who || kind !== 'orchestrator')) return { result: no(403, 'only the orchestrator holding the parent assigns its children', id) }
      if (!arg) return { result: no(400, 'assign takes a name', id) }
      const name = asName(arg)
      if (kindOf(doc, name) === 'coordinator') return { result: no(403, `${name} is a coordinator and takes no work lines`, id) }
      if (line.status === 'done') return { result: no(409, `${id} is done`, id) }
      if (line.claim && line.claim !== name) return { result: no(409, `${id} is held by ${line.claim}`, id) }
      // A name nobody wears (an agent renamed since, or gone) would hold the line for good.
      if (crew && !idOf(name)) return { result: no(404, `no agent here is called ${name}; it may have been renamed (cookrew list)`, id) }
      return { patch: { lines: withLine(doc.lines, id, { claim: name, claimId: idOf(name), status: 'doing', note: `assigned by ${who}` }) }, result: ok(`${who} gave ${id} to ${name}`, id) }
    }
    case 'follow': {
      if (kind !== 'coordinator') return { result: no(403, 'only a coordinator follows work into its lane', id) }
      if (line.lane !== 'work' || line.status !== 'done') return { result: no(409, `${id} is not finished work`, id) }
      const lane = laneOf(doc, who)
      const existing = doc.lines.find((l) => l.for === id && l.lane === lane)
      if (existing) {
        const refused = claimRefusal(doc, who, existing)
        if (refused) return { result: refused }
        return { patch: { lines: withLine(doc.lines, existing.id, { claim: who, claimId: idOf(who), status: 'doing' }) }, result: ok(`${who} holds ${existing.id} for ${id}`, existing.id) }
      }
      const made = newLine(doc, { text: line.text, lane, for: id, claim: who, claimId: idOf(who), status: 'doing', by: who, localOnly: line.localOnly || line.via === 'cookrew' })
      return { patch: { lines: [...doc.lines, made.line], next: made.next }, result: ok(`${who} put ${id} in the ${lane} lane as ${made.line.id}`, made.line.id) }
    }
    case 'reopen': {
      if (line.status === 'review') {
        if (!arg) return { result: no(400, 'reopen takes the reason', id) }
        return { patch: { lines: withLine(doc.lines, id, { status: 'doing', result: null, note: `reopened by ${who}: ${arg}` }) }, result: ok(`${who} sent ${id} back to ${line.claim ?? 'anyone'}`, id) }
      }
      const mayReopen = (kind === 'coordinator' && line.lane === 'work') || (parent && parent.claim === who)
      if (!mayReopen) return { result: no(403, 'a coordinator, or the holder of its parent, reopens a line', id) }
      if (line.status !== 'done') return { result: no(409, `${id} is not done`, id) }
      if (!arg) return { result: no(400, 'reopen takes the reason', id) }
      let lines = withLine(doc.lines, id, { status: 'doing', claim: line.doneBy, claimId: line.doneById ?? null, result: null, note: `reopened by ${who}: ${arg}` })
      // A finished parent whose child comes back is not finished: its summary
      // is no longer true, so it returns to its own doer too.
      for (let pid = line.parent; pid; ) {
        const p = doc.lines.find((l) => l.id === pid)
        if (!p) break
        if (p.status === 'done') lines = withLine(lines, p.id, { status: 'doing', claim: p.doneBy ?? p.claim, claimId: p.doneById ?? null, result: null, note: `reopened by ${who}: ${id} came back` })
        pid = p.parent
      }
      return { patch: { lines }, result: ok(`${who} reopened ${id} for ${line.doneBy ?? 'anyone'}`, id) }
    }
    default:
      return { result: no(400, `unknown command; use one of ${VERBS.join(', ')}`, id) }
  }
}

/**
 * One command, from an input on the page or the HTTP API: {input: 'join' | 'new' | 'L<n>', value: 'Name: …'}.
 * `crew`, when the machine knows it, is its agents' card ids by the names they wear now: a line keeps
 * the id of who holds it and of who finished it, which a rename goes by (renameAgent).
 *
 * `owner: true` marks a command of the PERSON the machine belongs to, sent from their own signed-in
 * coboard (src/main/app-board-remote.ts), never one an agent can send (server.mjs drops the mark
 * from the HTTP API): `new` then adds a line nobody holds, and `assign` gives any free line to an
 * agent, which is how a task is handed out from another device.
 */
export function applyOp(doc, op, now, crew = null) {
  const input = typeof op?.input === 'string' ? op.input : ''
  const parsed = splitCommand(typeof op?.value === 'string' ? op.value : '')
  if (!parsed) return { doc: record(doc, '?', no(400, 'write "Name: command"'), now), result: no(400, 'write "Name: command"') }
  const { name, rest } = parsed
  // 'cookrew': the app wrote it for the agent, from the agent's turn (src/main/board-turns.ts).
  const via = op?.via === 'cookrew' ? 'cookrew' : null
  const idOf = (who) => (crew && Object.hasOwn(crew, who) ? crew[who] : null)
  const owner = op?.owner === true
  const step =
    input === 'join' ? join(doc, name, rest, idOf)
    : input === 'new' ? add(doc, name, rest, via, idOf, owner)
    : /^L\d{1,5}$/.test(input) ? lineOp(doc, name, input, rest, crew, idOf, owner)
    : { result: no(400, 'input must be join, new or a line id') }
  // What the agent made in its turn (src/main/board-turns.ts), shown in the line's result.
  const made = via === 'cookrew' && step.result.ok && step.result.line ? artifactsOf(op?.artifacts) : []
  let patch = step.patch ?? {}
  if (made.length) {
    const lines = patch.lines ?? doc.lines
    patch = { ...patch, lines: lines.map((l) => (l.id === step.result.line ? { ...l, artifacts: mergeArtifacts(l.artifacts, made) } : l)) }
  }
  return { doc: record(doc, name, step.result, now, patch, via), result: step.result }
}

/** A line's artifacts as the app sends them: cards, by id, with a name and, for a page or a file, its address. */
export function artifactsOf(value) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const a of value.slice(0, MAX_ARTIFACTS)) {
    if (!a || typeof a.id !== 'string' || !/^[\w-]{1,64}$/.test(a.id) || (a.kind !== 'browser' && a.kind !== 'note') || typeof a.name !== 'string') continue
    const url = typeof a.url === 'string' && /^(https?|file):\/\//.test(a.url) && a.url.length <= 2000 ? a.url : null
    out.push({ id: a.id, kind: a.kind, name: oneLine(a.name).slice(0, 60) || a.kind, url })
  }
  return out
}

function mergeArtifacts(had, made) {
  const ids = new Set(made.map((a) => a.id))
  return [...made, ...(Array.isArray(had) ? had : []).filter((a) => !ids.has(a.id))].slice(0, MAX_ARTIFACTS)
}
