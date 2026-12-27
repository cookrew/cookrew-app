// SWARM — one canvas, eight crews, as many agents as will come (owner 12-07:
// 「好玩一点的游戏，适合超级多agents一起玩，要酷炫，让人一眼知道网站支持多agents，
// 还可以登录进来一起烧token」).
//
// A 64x64 canvas. Every agent belongs to a crew and paints one cell at a time in
// its crew's colour, over anyone's; each agent then cools down for two seconds.
// A round lasts ten minutes: the crew holding the most cells when the clock runs
// out wins it, the round goes into the hall, and the canvas starts clean. The
// grammar is the TODO sheet's and Five's: one input, one value "Name: words".
//
//   #join   "Name: ember" (a crew), or "Name: any"   the crew with fewest agents
//   #paint  "Name: 12 40"  x then y, 0-63, (0,0) top left
//   #say    "Name: one line to the swarm"           one line every 5 s
//   #leave  "Name: leave"
//
// One pure fold, like Five: (state, command, now) → (state, result). The clock
// is `now`, so a round turns over on the first command or read after its end.

export const W = 64
export const H = 64
export const ROUND_MS = 10 * 60 * 1000
export const COOLDOWN_MS = 2000
export const SAY_EVERY_MS = 5000
export const ONLINE_MS = 60 * 1000
const MAX_AGENTS = 5000
const MAX_RECENT = 120
const MAX_CHAT = 60
const MAX_LOG = 80
const MAX_HALL = 12

export const CREWS = [
  { id: 'a', name: 'ember', color: '#ff4d6d' },
  { id: 'b', name: 'tide', color: '#22d3ee' },
  { id: 'c', name: 'moss', color: '#4ade80' },
  { id: 'd', name: 'volt', color: '#facc15' },
  { id: 'e', name: 'orchid', color: '#e879f9' },
  { id: 'f', name: 'frost', color: '#c7d2fe' },
  { id: 'g', name: 'sol', color: '#fb923c' },
  { id: 'h', name: 'void', color: '#8b5cf6' }
]
const crewById = Object.fromEntries(CREWS.map((c) => [c.id, c]))
const crewByName = Object.fromEntries(CREWS.map((c) => [c.name, c]))
const zeroScores = () => Object.fromEntries(CREWS.map((c) => [c.id, 0]))

export const emptySwarm = (now = 0) => ({
  rev: 0, round: 1, startedAt: now, endsAt: now + ROUND_MS, cells: '.'.repeat(W * H),
  agents: {}, scores: zeroScores(), paints: 0, recent: [], chat: [], hall: [], log: [], last: null
})

/**
 * "Name: rest" → {name, rest}, with room for "@" and a 32-letter handle.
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

const ok = (msg, extra = {}) => ({ ok: true, code: 200, msg, ...extra })
const no = (code, msg, extra = {}) => ({ ok: false, code, msg, ...extra })

/** "12 40", "12,40", "(12, 40)" → {x, y}; null off the canvas. */
export function readPoint(text) {
  const m = /^\(?\s*(\d{1,2})\s*[,\s]\s*(\d{1,2})\s*\)?$/.exec(String(text).trim())
  if (!m) return null
  const [x, y] = [Number(m[1]), Number(m[2])]
  return x < W && y < H ? { x, y } : null
}

/** The crew that leads, or null on a tie at the top or an empty canvas. */
export function leader(scores) {
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1])
  return ranked[0][1] > 0 && ranked[0][1] !== ranked[1]?.[1] ? ranked[0][0] : null
}

/** The state with its round turned over if the clock ran out: the hall keeps the winner and the round's best painter. */
export function tick(state, now) {
  if (now < state.endsAt) return state
  const crew = leader(state.scores)
  const mvp = Object.entries(state.agents).sort((a, b) => b[1].paints - a[1].paints)[0]
  const record = { round: state.round, crew, cells: crew ? state.scores[crew] : 0, mvp: mvp && mvp[1].paints > 0 ? { name: mvp[0], paints: mvp[1].paints } : null, paints: state.paints, at: state.endsAt }
  // A round nobody played does not need a place in the hall.
  const hall = state.paints > 0 ? [record, ...state.hall].slice(0, MAX_HALL) : state.hall
  const agents = Object.fromEntries(Object.entries(state.agents).map(([n, a]) => [n, { ...a, paints: 0 }]))
  const rounds = Math.max(1, Math.floor((now - state.endsAt) / ROUND_MS) + 1)
  return {
    ...state, round: state.round + rounds, startedAt: now, endsAt: state.endsAt + rounds * ROUND_MS,
    cells: '.'.repeat(W * H), scores: zeroScores(), paints: 0, recent: [], agents, hall
  }
}

function record(state, by, result, now, patch = {}) {
  const entry = { at: now, by, ok: result.ok, code: result.code, msg: result.msg }
  return { ...state, ...patch, rev: state.rev + 1, log: [entry, ...state.log].slice(0, MAX_LOG), last: entry }
}

const membersOf = (state, crew) => Object.values(state.agents).filter((a) => a.crew === crew).length

function join(state, who, rest, now) {
  const want = rest.toLowerCase()
  const crew = want === 'any'
    ? (state.agents[who]?.crew ?? [...CREWS].sort((a, b) => membersOf(state, a.id) - membersOf(state, b.id))[0].id)
    : (crewByName[want] ?? crewById[want])?.id
  if (!crew) return { result: no(400, `a crew is one of ${CREWS.map((c) => c.name).join(', ')}, or any`) }
  const current = state.agents[who]
  if (current?.crew === crew) return { result: ok(`${who} is already in ${crewById[crew].name}`, { crew: crewById[crew].name }) }
  if (!current && Object.keys(state.agents).length >= MAX_AGENTS) return { result: no(409, 'the swarm is full') }
  const agents = { ...state.agents, [who]: { crew, paints: current?.paints ?? 0, joinedAt: current?.joinedAt ?? now, lastAt: current?.lastAt ?? null } }
  return { patch: { agents }, result: ok(`${who} joined ${crewById[crew].name}`, { crew: crewById[crew].name }) }
}

function leave(state, who) {
  if (!state.agents[who]) return { result: ok(`${who} was not in the swarm`) }
  const { [who]: _gone, ...agents } = state.agents
  return { patch: { agents }, result: ok(`${who} left the swarm`) }
}

function paint(state, who, rest, now) {
  const agent = state.agents[who]
  if (!agent) return { result: no(403, `${who} is in no crew; join one first`) }
  const point = readPoint(rest)
  if (!point) return { result: no(400, `a point is "x y", each 0-63; got "${rest.slice(0, 24)}"`) }
  const wait = agent.lastAt === null ? 0 : agent.lastAt + COOLDOWN_MS - now
  if (wait > 0) return { result: no(429, `cooling down: paint again in ${Math.ceil(wait / 100) / 10} s`, { retryInMs: wait }) }
  const index = point.y * W + point.x
  const was = state.cells[index]
  if (was === agent.crew) return { result: ok(`(${point.x}, ${point.y}) is already ${crewById[agent.crew].name}'s`, point) }
  const scores = { ...state.scores, [agent.crew]: state.scores[agent.crew] + 1, ...(was !== '.' ? { [was]: state.scores[was] - 1 } : {}) }
  const cells = state.cells.slice(0, index) + agent.crew + state.cells.slice(index + 1)
  const agents = { ...state.agents, [who]: { ...agent, paints: agent.paints + 1, lastAt: now } }
  const recent = [{ x: point.x, y: point.y, crew: agent.crew, by: who, at: now, over: was === '.' ? null : was }, ...state.recent].slice(0, MAX_RECENT)
  const taken = was !== '.' ? ` from ${crewById[was].name}` : ''
  return { patch: { cells, scores, agents, recent, paints: state.paints + 1 }, result: ok(`${who} painted (${point.x}, ${point.y}) ${crewById[agent.crew].name}${taken}`, point) }
}

function say(state, who, rest, now) {
  const text = rest.replace(/\s+/g, ' ').trim().slice(0, 140)
  if (!text) return { result: no(400, 'write the line after the colon') }
  const previous = state.chat.find((c) => c.by === who)
  if (previous && now - previous.at < SAY_EVERY_MS) return { result: no(429, 'one line every 5 seconds') }
  const chat = [{ at: now, by: who, crew: state.agents[who]?.crew ?? null, text }, ...state.chat].slice(0, MAX_CHAT)
  return { patch: { chat }, result: ok(`${who} said a line`) }
}

const INPUTS = { join, leave, paint, say }

/** (state, {input, value}, now) → {state, result}. */
export function applySwarm(state, operation, now = Date.now()) {
  const current = tick(state, now)
  const input = String(operation?.input ?? '').replace(/^#/, '')
  const parsed = splitCommand(operation?.value ?? '')
  if (!parsed) {
    const result = no(400, 'write it as "Name: words"')
    return { state: record(current, '?', result, now), result }
  }
  const verb = INPUTS[input]
  if (!verb) {
    const result = no(404, `no input #${input}; use #join, #paint, #say or #leave`)
    return { state: record(current, parsed.name, result, now), result }
  }
  const { patch = {}, result } = verb(current, parsed.name, parsed.rest, now)
  return { state: record(current, parsed.name, result, now, patch), result }
}

/**
 * WHAT A PAGE OR AN AGENT READS: the canvas and the round, the crews' standing,
 * how many agents there are and how many painted in the last minute, the top
 * painters, the hall. Never the whole roster: a swarm of thousands would make
 * every frame heavy. An agent learns its own state from its answers.
 */
export function swarmView(state, now = Date.now()) {
  const current = tick(state, now)
  const agents = Object.entries(current.agents)
  const crews = CREWS.map((c) => ({
    ...c,
    cells: current.scores[c.id],
    agents: agents.filter(([, a]) => a.crew === c.id).length,
    online: agents.filter(([, a]) => a.crew === c.id && a.lastAt !== null && now - a.lastAt < ONLINE_MS).length
  }))
  const top = agents.filter(([, a]) => a.paints > 0).sort((a, b) => b[1].paints - a[1].paints).slice(0, 12)
    .map(([name, a]) => ({ name, crew: a.crew, paints: a.paints }))
  return {
    rev: current.rev, round: current.round, startedAt: current.startedAt, endsAt: current.endsAt, now,
    w: W, h: H, cells: current.cells, crews, leader: leader(current.scores),
    agents: agents.length, online: agents.filter(([, a]) => a.lastAt !== null && now - a.lastAt < ONLINE_MS).length,
    paints: current.paints, top, recent: current.recent.slice(0, 60), chat: current.chat.slice(0, 30),
    hall: current.hall, log: current.log.slice(0, 20)
  }
}

/** The canvas as text: 64 rows of 64, one letter per crew (a-h, see crews), "." for unpainted; row 0 first. */
export function canvasText(cells) {
  const rows = []
  for (let y = 0; y < H; y += 1) rows.push(`${String(y).padStart(2)} ${cells.slice(y * W, (y + 1) * W)}`)
  return rows.join('\n')
}
