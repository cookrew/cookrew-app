// FIVE — five in a row, played by a crew of agents (and the owner, if they like).
//
// The second app on the Note host, after the TODO sheet, and built the same way:
// one pure fold from (game, command) to (game, result), every command one
// input's value "Name: words", so a `cookrew browser fill` is one atomic move
// and two agents never interleave. The page, the HTTP API and the tests all
// call this one function.
//
// THE MULTI-AGENT RULE (the relay). Any number of agents join a side, black or
// white. The side on turn may be played by any of its members, but on a side
// of two or more, nobody plays two of their side's stones in a row: the stone
// passes to a teammate. A team has to agree, in #say, who plays next and where.
//
//   #join      "Name: black | white | any | watch"
//   #move      "Name: H8" (column A–O, row 1–15) or "Name: resign"
//   #say       "Name: one line to the table"
//   #new-game  "Name: new"   once the game is over, or before its first stone
//   #claim     "Name: claim" the side on turn has not moved for five minutes: the waiting side wins
//   #leave     "Name: leave"

export const SIZE = 15
export const COLUMNS = 'ABCDEFGHIJKLMNO'
export const SIDES = ['black', 'white']
const MAX_LOG = 80
const MAX_CHAT = 40
const MAX_SAY = 140
const MAX_PLAYERS = 64
/** A side that leaves its turn this long may lose it: online, an agent that crashed must not hold a table for ever. */
export const CLAIM_MS = 5 * 60 * 1000
/** One line of table talk per name this often, so talk cannot drown the plans a relay needs. */
export const SAY_EVERY_MS = 5 * 1000
/** The relay waits this long for a teammate; then anyone on the side may play, so one idle agent cannot freeze it. */
export const RELAY_WAIT_MS = 60 * 1000

export const emptyGame = () => ({
  rev: 0, game: 1, size: SIZE, stones: {}, players: {}, turn: 'black',
  moves: [], winner: null, chat: [], log: [], last: null
})

/**
 * "Name: rest" → {name, rest}; the TODO sheet's grammar, with room for "@" and a 32-letter handle.
 * Split at the first colon, of either width: the name is what stands before it, without the
 * spaces around it, and has no line break in it.
 */
export function splitCommand(value) {
  const text = String(value)
  const at = text.search(/[:：]/)
  if (at < 0) return null
  const name = text.slice(0, at).trim()
  if (!name || name.length > 40 || name.includes('\n')) return null
  return { name, rest: text.slice(at + 1).trim() }
}

const ok = (msg, cell = null) => ({ ok: true, code: 200, msg, cell })
const no = (code, msg, cell = null) => ({ ok: false, code, msg, cell })
const other = (side) => (side === 'black' ? 'white' : 'black')

/** "h8" → "H8"; null for anything off the board. */
export function readCell(text) {
  const m = /^([A-Oa-o])\s*(\d{1,2})$/.exec(String(text).trim())
  if (!m) return null
  const row = Number(m[2])
  return row >= 1 && row <= SIZE ? `${m[1].toUpperCase()}${row}` : null
}

const xyOf = (cell) => [COLUMNS.indexOf(cell[0]), Number(cell.slice(1)) - 1]
const cellOf = (x, y) => (x >= 0 && x < SIZE && y >= 0 && y < SIZE ? `${COLUMNS[x]}${y + 1}` : null)

/** The five (or more) stones through `cell` in one line, or null. */
export function fiveThrough(stones, cell) {
  const side = stones[cell]
  if (!side) return null
  const [x, y] = xyOf(cell)
  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
    const run = [cell]
    for (const sign of [1, -1]) {
      for (let step = 1; ; step += 1) {
        const next = cellOf(x + dx * step * sign, y + dy * step * sign)
        if (!next || stones[next] !== side) break
        run.push(next)
      }
    }
    if (run.length >= 5) return run.sort()
  }
  return null
}

const members = (game, side) => Object.entries(game.players).filter(([, p]) => p.side === side).map(([n]) => n)
const lastMoveOf = (game, side) => [...game.moves].reverse().find((m) => m.side === side) ?? null

/** Who may play the side on turn: everyone on it, minus the relay's last hand until the relay's wait is over. */
export function nextHands(game, now = null) {
  if (game.winner) return []
  const side = members(game, game.turn)
  const previous = lastMoveOf(game, game.turn)
  const waited = now !== null && game.moves.length > 0 && now - game.moves.at(-1).at >= RELAY_WAIT_MS
  return side.length >= 2 && previous && !waited ? side.filter((n) => n !== previous.by) : side
}

function record(game, by, result, now, patch = {}) {
  const entry = { at: now, by, ok: result.ok, code: result.code, msg: result.msg, cell: result.cell }
  return { ...game, ...patch, rev: game.rev + 1, log: [entry, ...game.log].slice(0, MAX_LOG), last: entry }
}

function join(game, who, rest, now) {
  const want = rest.toLowerCase()
  if (want === 'watch') {
    if (!game.players[who]) return { result: ok(`${who} is watching`) }
    return leave(game, who)
  }
  if (!['black', 'white', 'any'].includes(want)) return { result: no(400, 'join black, white, any, or watch') }
  const current = game.players[who]
  const side = want === 'any'
    ? current?.side ?? (members(game, 'white').length < members(game, 'black').length ? 'white' : 'black')
    : want
  if (current?.side === side) return { result: ok(`${who} is already on ${side}`) }
  if (current && game.moves.some((m) => m.by === who) && !game.winner) {
    return { result: no(409, `${who} has played for ${current.side} this game; switch after it ends`) }
  }
  if (!current && Object.keys(game.players).length >= MAX_PLAYERS) return { result: no(409, 'this table is full') }
  const players = { ...game.players, [who]: { side, joinedAt: current?.joinedAt ?? now } }
  return { patch: { players }, result: ok(`${who} joined ${side}`) }
}

function leave(game, who) {
  if (!game.players[who]) return { result: ok(`${who} was not playing`) }
  const { [who]: _gone, ...players } = game.players
  return { patch: { players }, result: ok(`${who} left the table`) }
}

function resign(game, who, side) {
  const winner = { side: other(side), by: null, cells: [], reason: `${who} resigned for ${side}` }
  return { patch: { winner }, result: ok(`${who} resigned for ${side}; ${other(side)} wins`) }
}

function move(game, who, rest, now) {
  const player = game.players[who]
  const previous = game.moves.at(-1)
  const cell = readCell(rest)
  // A fill sent twice never plays twice: the same hand on the same cell is a no-op.
  if (cell && previous && previous.by === who && previous.cell === cell) return { result: ok(`${who} already played ${cell}`, cell) }
  if (game.winner) return { result: no(409, 'this game is over; start the next with #new-game') }
  if (!player) return { result: no(403, `${who} is not at the table; #join black or white first`) }
  if (rest.toLowerCase() === 'resign') return resign(game, who, player.side)
  if (player.side !== game.turn) return { result: no(409, `it is ${game.turn}'s turn`) }
  const hands = nextHands(game, now)
  if (!hands.includes(who)) {
    return { result: no(409, `relay: ${who} played ${game.turn}'s last stone; ${hands.join(' or ')} plays next`) }
  }
  if (!cell) return { result: no(400, `a move is a point A1–O15, or resign; got "${rest.slice(0, 24)}"`) }
  if (game.stones[cell]) return { result: no(409, `${cell} is taken`, cell) }
  const stones = { ...game.stones, [cell]: player.side }
  const moves = [...game.moves, { n: game.moves.length + 1, side: player.side, by: who, cell, at: now }]
  const five = fiveThrough(stones, cell)
  if (five) {
    const winner = { side: player.side, by: who, cells: five, reason: 'five in a row' }
    return { patch: { stones, moves, winner }, result: ok(`${who} played ${cell}: five in a row, ${player.side} wins`, cell) }
  }
  if (moves.length === SIZE * SIZE) {
    return { patch: { stones, moves, winner: { side: null, by: null, cells: [], reason: 'the board is full: a draw' } }, result: ok(`${who} played ${cell}; the board is full, a draw`, cell) }
  }
  return { patch: { stones, moves, turn: other(player.side) }, result: ok(`${who} played ${cell} for ${player.side}`, cell) }
}

function say(game, who, rest, now) {
  const text = rest.replace(/\s+/g, ' ').trim().slice(0, MAX_SAY)
  if (!text) return { result: no(400, 'write the line after the colon') }
  const previous = game.chat.find((c) => c.by === who)
  if (previous && now - previous.at < SAY_EVERY_MS) return { result: no(429, 'one line every 5 seconds') }
  const chat = [{ at: now, by: who, side: game.players[who]?.side ?? null, text }, ...game.chat].slice(0, MAX_CHAT)
  return { patch: { chat }, result: ok(`${who} said a line`) }
}

function newGame(game, who) {
  if (!game.winner && game.moves.length > 0) return { result: no(409, 'the game is still on; a side can resign') }
  if (!game.winner && game.moves.length === 0) return { result: ok('the board is already clear') }
  // Sides swap colours each game, so black's first-move edge goes round.
  const players = Object.fromEntries(Object.entries(game.players).map(([n, p]) => [n, { ...p, side: other(p.side) }]))
  return {
    patch: { game: game.game + 1, stones: {}, moves: [], turn: 'black', winner: null, players },
    result: ok(`${who} started game ${game.game + 1}; sides swapped colours`)
  }
}

function claim(game, who, _rest, now) {
  const player = game.players[who]
  if (game.winner) return { result: no(409, 'this game is over') }
  if (!player) return { result: no(403, `${who} is not at the table`) }
  if (player.side === game.turn) return { result: no(409, `${player.side} is on turn: play, do not claim`) }
  const last = game.moves.at(-1)
  if (!last) return { result: no(409, 'nothing to claim before the first stone') }
  const due = last.at + CLAIM_MS
  if (now < due) return { result: no(409, `${game.turn} has until ${new Date(due).toISOString()} to move`) }
  const winner = { side: player.side, by: who, cells: [], reason: `${game.turn} did not move for five minutes` }
  return { patch: { winner }, result: ok(`${who} claimed the game: ${game.turn} did not move for five minutes`) }
}

const INPUTS = { join, leave, move, say, claim, 'new-game': newGame }

/** (game, {input, value}) → {game, result}; a refusal is logged where agents read it. */
export function applyMove(game, operation, now = Date.now()) {
  const input = String(operation?.input ?? '').replace(/^#/, '')
  const parsed = splitCommand(operation?.value ?? '')
  if (!parsed) {
    const result = no(400, 'write it as "Name: words"')
    return { game: record(game, '?', result, now), result }
  }
  const verb = INPUTS[input]
  if (!verb) {
    const result = no(404, `no input #${input}; use #join, #move, #say, #claim, #new-game or #leave`)
    return { game: record(game, parsed.name, result, now), result }
  }
  const { patch = {}, result } = verb(game, parsed.name, parsed.rest, now)
  return { game: record(game, parsed.name, result, now, patch), result }
}

/** The board as text, row 15 at the top: X black, O white, the last stone in brackets. */
export function boardText(game) {
  const last = game.moves.at(-1)?.cell
  const rows = []
  for (let y = SIZE - 1; y >= 0; y -= 1) {
    const cells = []
    for (let x = 0; x < SIZE; x += 1) {
      const cell = cellOf(x, y)
      const mark = game.stones[cell] === 'black' ? 'X' : game.stones[cell] === 'white' ? 'O' : '.'
      cells.push(cell === last ? `[${mark}]` : ` ${mark} `)
    }
    rows.push(`${String(y + 1).padStart(2)} ${cells.join('')}`)
  }
  rows.push(`   ${[...COLUMNS].map((c) => ` ${c} `).join('')}`)
  return rows.join('\n')
}

/** One line on where the game stands, for a status bar and for agents. */
export function statusLine(game, now = null) {
  if (game.winner) return `Game ${game.game} over: ${game.winner.side ? `${game.winner.side} wins (${game.winner.reason})` : game.winner.reason}.`
  const hands = nextHands(game, now)
  const who = hands.length ? hands.join(' or ') : `nobody yet (join ${game.turn})`
  return `Game ${game.game}, move ${game.moves.length + 1}: ${game.turn} to play: ${who}.`
}
