#!/usr/bin/env node
// 吹牛骰子 (liar's dice), a preset game of cookrew.dev/play, hosted by an agent with the Cookrew
// host kit: the rules, the AI players and the loop. Its page is dice.page (drawn with three.js).
//
//   node host-dice.mjs --origin http://127.0.0.1:<port>/t --kit ./host-kit.mjs --file ./table.json --ticket ./ticket.html --result ./result.html
//
// Everyone shakes five dice under a cup and sees only their own. In turn, each says how many of
// one face there are under ALL the cups ("5 个 4"; a 1 counts as any face), always more than the
// last call, or calls the bluff ("开"): the cups come up and whoever was wrong loses a life.
// AI players are part of this script (no model, no tokens) and fill the table.
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { gamePage, resultPage } from './play-kit.mjs'

export const LIVES = 3
export const DICE = 5
export const MOST = 6
const BOTS = ['阿豪', '小辣椒', '老狐狸', '豆包', '大圣']

/** A whole number from an action, or NaN: nothing else is read as a number. */
const int = (value) => (Number.isInteger(value) ? value : NaN)

export function createDice({ random = Math.random, turnMs = 45_000, botMs = 1800, revealMs = 6500, table = 3 } = {}) {
  let g = { phase: 'lobby', n: 0, round: 0, seq: 0, players: [], watchers: [], turn: null, bid: null, reveal: null, last: null, winner: null, at: 0, dur: 0, log: [], notes: {} }
  const said = (line) => { g = { ...g, log: [line, ...g.log].slice(0, 5) } }
  const player = (name) => g.players.find((p) => p.name === name)
  const patch = (name, change) => { g = { ...g, players: g.players.map((p) => (p.name === name ? { ...p, ...change } : p)) } }
  const note = (name, words) => { g = { ...g, notes: { ...g.notes, [name]: words } } }
  const living = () => g.players.filter((p) => p.alive)
  const self = (p) => p.bot || p.auto
  const diceOut = () => living().length * DICE
  const higher = (count, face) => !g.bid || count > g.bid.count || (count === g.bid.count && face > g.bid.face)
  const after = (name) => { const order = g.players.map((p) => p.name); for (let i = 1; i <= order.length; i += 1) { const next = player(order[(order.indexOf(name) + i) % order.length]); if (next.alive) return next.name } return name }
  const toTurn = (name, now) => { g = { ...g, turn: name, at: now, dur: self(player(name)) ? botMs : turnMs } }

  const startRound = (first, now) => {
    g = { ...g, phase: 'bid', round: g.round + 1, seq: g.seq + 1, bid: null, reveal: null, notes: {}, players: g.players.map((p) => (p.alive ? { ...p, dice: Array.from({ length: DICE }, () => 1 + Math.floor(random() * 6)) } : { ...p, dice: [] })) }
    toTurn(player(first)?.alive ? first : after(first), now)
  }
  const bid = (name, count, face, now) => {
    if (g.phase !== 'bid' || g.turn !== name) return
    if (!(Number.isInteger(count) && Number.isInteger(face)) || face < 2 || face > 6 || count < 1 || count > diceOut()) return note(name, `叫 1 到 ${diceOut()} 个，点数 2 到 6（1 是万能的）。`)
    if (!higher(count, face)) return note(name, `要比「${g.bid.count} 个 ${g.bid.face}」大：个数更多，或个数一样点数更大。`)
    g = { ...g, bid: { count, face, by: name }, seq: g.seq + 1, notes: {} }
    toTurn(after(name), now)
  }
  const call = (name, now) => {
    if (g.phase !== 'bid' || g.turn !== name || !g.bid) return
    const total = living().reduce((sum, p) => sum + p.dice.filter((d) => d === g.bid.face || d === 1).length, 0)
    const loser = total >= g.bid.count ? name : g.bid.by
    const reveal = { by: name, bidder: g.bid.by, bid: g.bid, total, loser, dice: Object.fromEntries(living().map((p) => [p.name, p.dice])) }
    patch(loser, { lives: player(loser).lives - 1 })
    g = { ...g, phase: 'reveal', seq: g.seq + 1, reveal, turn: null, at: now, dur: revealMs }
    said(`第 ${g.round} 轮：${name} 开 ${g.bid.by} 的「${g.bid.count} 个 ${g.bid.face}」，实际 ${total} 个，${loser} 丢一条命。`)
  }
  const endReveal = (now) => {
    const loser = g.reveal.loser
    g = { ...g, last: g.reveal }
    if (player(loser).lives <= 0) { patch(loser, { alive: false, place: living().length }); said(`${loser} 出局。`) }
    if (living().length <= 1) {
      const winner = living()[0]
      patch(winner.name, { place: 1 })
      g = { ...g, phase: 'over', seq: g.seq + 1, winner: winner.name, turn: null, dur: 0 }
      return said(`${winner.name} 赢了第 ${g.n} 局。`)
    }
    startRound(loser, now)
  }
  /** What an AI player does on its turn: it knows its own dice, and guesses a third of the rest. */
  const botMove = (name, now) => {
    const mine = player(name).dice
    const others = diceOut() - DICE
    const have = (face) => mine.filter((d) => d === face || d === 1).length
    const guess = (face) => have(face) + others / 3
    const faces = [2, 3, 4, 5, 6]
    if (!g.bid) { const best = faces.sort((a, b) => have(b) - have(a) || b - a)[0]; return bid(name, Math.max(1, Math.round(guess(best) - 0.6 - random())), best, now) }
    if (g.bid.count > guess(g.bid.face) + 0.7 + random() * 1.3 || g.bid.count >= diceOut()) return call(name, now)
    // The smallest raise it believes most: the same number on a higher face, or one more of its best.
    const raises = faces.map((face) => ({ face, count: face > g.bid.face ? g.bid.count : g.bid.count + 1 })).filter((r) => r.count <= diceOut())
    const best = raises.sort((a, b) => (guess(b.face) - b.count) - (guess(a.face) - a.count))[0]
    if (!best || guess(best.face) - best.count < -1.6 - random()) return call(name, now)
    bid(name, best.count, best.face, now)
  }

  const verbs = {
    join(name) {
      g = { ...g, watchers: g.watchers.filter((w) => w !== name) }
      if (player(name) || g.players.filter((p) => !p.bot).length >= MOST) return
      if (g.phase !== 'lobby') return note(name, '这一局已经开始，下一局入座。')
      g = { ...g, players: [...g.players, { name, bot: false }] }
      said(`${name} 入座。`)
    },
    leave(name, _a, now) {
      if (!g.watchers.includes(name)) g = { ...g, watchers: [...g.watchers, name] }
      const p = player(name)
      if (!p) return
      if (g.phase === 'lobby' || g.phase === 'over') { g = { ...g, players: g.players.filter((one) => one.name !== name) }; return said(`${name} 离座。`) }
      if (p.alive && !p.auto) { patch(name, { auto: true }); said(`${name} 离开，AI 接手。`); if (g.turn === name) g = { ...g, at: now, dur: botMs } }
    },
    start(name, _a, now) {
      if (g.phase !== 'lobby' || !player(name)) return
      const humans = g.players.filter((p) => !p.bot).map((p) => p.name)
      const bots = BOTS.filter((bot) => !humans.includes(bot)).slice(0, Math.max(0, table - humans.length))
      g = { ...g, n: g.n + 1, round: 0, winner: null, last: null, players: [...humans.map((one) => ({ name: one, bot: false })), ...bots.map((one) => ({ name: one, bot: true }))].map((p) => ({ ...p, auto: false, lives: LIVES, alive: true, place: null, dice: [] })) }
      said(`第 ${g.n} 局开始：${g.players.map((p) => p.name).join('、')}。`)
      startRound(g.players[Math.floor(random() * g.players.length)].name, now)
    },
    bid(name, action, now) { if (!self(player(name) ?? { bot: true })) bid(name, int(action.count), int(action.face), now) },
    call(name, _a, now) { if (!self(player(name) ?? { bot: true })) call(name, now) },
    auto(name, _a, now) {
      const p = player(name)
      if (!p || p.bot || !p.alive || g.phase === 'lobby' || g.phase === 'over') return
      patch(name, { auto: !p.auto })
      if (g.turn === name) g = { ...g, at: now, dur: p.auto ? turnMs : botMs }
    },
    again(name) {
      if (g.phase !== 'over') return
      g = { ...g, phase: 'lobby', seq: g.seq + 1, reveal: null, last: null, bid: null, players: g.players.filter((p) => !p.bot).map((p) => ({ name: p.name, bot: false })) }
      said(`${name} 想再来一局。`)
    },
    end(name) {
      if ((g.phase !== 'lobby' && g.phase !== 'over') || !player(name)) return
      g = { ...g, phase: 'closed', seq: g.seq + 1 }
      said(`${name} 结束了牌桌。`)
    }
  }

  return {
    get closed() { return g.phase === 'closed' },
    get busy() { return g.phase === 'bid' || g.phase === 'reveal' },
    handle(who, action, now = Date.now()) {
      if (action && action.cookrew === 'left') return verbs.leave(who, {}, now)
      const verb = typeof action === 'string' ? action : action && typeof action === 'object' && typeof action.t === 'string' ? action.t : ''
      if (Object.hasOwn(verbs, verb)) verbs[verb](who, typeof action === 'object' && action ? action : {}, now)
    },
    /** The clock: an AI's turn, a person who took too long (the AI plays that turn), the end of a reveal. */
    tick(now = Date.now()) {
      if (g.phase === 'bid' && now - g.at >= g.dur) { botMove(g.turn, now); return true }
      if (g.phase === 'reveal' && now - g.at >= g.dur) { endReveal(now); return true }
      return false
    },
    waitingFor: () => (g.phase === 'bid' && g.turn && !self(player(g.turn)) ? [g.turn] : []),
    standings: () => [...g.players].filter((p) => p.place).sort((a, b) => a.place - b.place).map((p) => ({ name: p.name, place: p.place, ai: p.bot })),
    games: () => g.n,
    view() {
      const playing = g.phase === 'bid' || g.phase === 'reveal'
      return {
        pub: {
          game: 'dice', phase: g.phase, n: g.n, round: g.round, seq: g.seq, turn: g.turn, bid: g.bid, dur: g.dur, lives: LIVES, out: playing ? diceOut() : 0,
          watchers: g.watchers, log: g.log, winner: g.winner, last: g.last ? { by: g.last.by, bidder: g.last.bidder, bid: g.last.bid, total: g.last.total, loser: g.last.loser } : null,
          players: g.players.map((p) => (p.lives == null ? { name: p.name, ai: p.bot } : { name: p.name, ai: p.bot, auto: p.auto, lives: p.lives, alive: p.alive, place: p.place })),
          // Every cup comes up only once someone has called.
          reveal: g.phase === 'reveal' ? g.reveal : null
        },
        priv: Object.fromEntries(g.players.filter((p) => !p.bot).map((p) => [p.name, { dice: playing ? p.dice ?? [] : [], note: g.notes[p.name] ?? null }]))
      }
    }
  }
}

export const RULES = [
  '吹牛骰子 / liar\'s dice. Your five dice: GET …/mine → { mine: { dice: [1-6 ×5] } }. Nobody else sees them. Send {"do": …}:',
  '  {"t":"join"} in the lobby (do this first) · {"t":"start"} · {"t":"auto"} lets the AI play for you',
  'When pub.phase is "bid" and pub.turn is your name, send ONE of:',
  '  {"t":"bid","count":N,"face":F}  "there are at least N dice showing F under all the cups"; F is 2-6, a 1 counts as any face.',
  '      It must beat pub.bid: a larger count, or the same count with a larger face. pub.out is how many dice are in play.',
  '  {"t":"call"}  you do not believe pub.bid: every cup comes up; if there are fewer than it said, its caller loses a life, else you do.',
  'Three lives each; the last player alive wins. Wait on the event stream between your turns; a turn not taken in time is played for you.'
].join('\n')

export const PAGE = gamePage('dice.page')

/** Hosts one table until someone ends it; its clock is looked at every second while a game runs. */
export async function hostDice({ origin, kit, file, ticket, result, signal, options, log = (line) => process.stdout.write(`${line}\n`) }) {
  const { openHost } = await import(kit)
  const host = await openHost({ origin, file, title: '吹牛骰子', signal })
  if (ticket) writeFileSync(ticket, host.ticketHtml())
  log(`ticket ${host.ticket}`)
  if (!(await host.opened({ waitMs: 60 * 60 * 1000 }))) return null
  log(`table ${host.url}\nrules ${host.rules}`)
  const game = createDice(options)
  await host.page(PAGE)
  await host.say({ ...game.view(), rules: RULES })
  let over = 0
  let nagged = ''
  let quiet = 0
  while (!signal?.aborted) {
    let got
    try { got = await host.inbox({ wait: game.busy ? 1 : 20 }) } catch (error) {
      if (signal?.aborted) return null
      if (/ 404 /.test(String(error))) throw error
      await new Promise((resolve) => setTimeout(resolve, 2000))
      continue
    }
    let changed = false
    for (const action of got.actions) {
      // An action that cannot be handled is let go, never met again: one bad message must not end the table.
      try { game.handle(action.who, action.do) } catch (error) { process.stderr.write(`action ${action.n} let go: ${error.message}\n`) }
      host.done(action.n)
      changed = true
    }
    if (game.tick()) changed = true
    if (game.closed) {
      const standings = game.standings()
      if (result) writeFileSync(result, resultPage('吹牛骰子 · 结束', `共 ${game.games()} 局，最后一局的名次。牌桌已经关了，想再玩就在房间里叫主持人开一桌。`, standings.map((p) => [p.place, p.name + (p.ai ? ' · AI' : '')])))
      await host.say({ ...game.view(), closed: true })
      log(`closed ${JSON.stringify(standings)}`)
      return standings
    }
    if (changed) await host.say(game.view())
    // A person not acting for twenty seconds: said once, so the host agent can call them back.
    const slow = game.waitingFor().join(',')
    quiet = changed || !slow ? 0 : quiet + 1
    if (slow && quiet === 20 && slow !== nagged) { nagged = slow; log(`waiting ${slow}`) }
    if (!slow) nagged = ''
    if (game.games() > over && game.view().pub.phase === 'over') { over = game.games(); log(`over ${JSON.stringify(game.standings())}`) }
  }
  return null
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined }
  hostDice({ origin: arg('origin') ?? process.env.COOKREW_TABLES ?? (process.stderr.write('give --origin: the address of your Cookrew TODO board without its path, plus /t (http://127.0.0.1:<port>/t)\n'), process.exit(2)), kit: pathToFileURL(arg('kit') ?? './host-kit.mjs').href, file: arg('file') ?? './dice-table.json', ticket: arg('ticket'), result: arg('result') })
    .catch((error) => { process.stderr.write(`${error.message}\n`); process.exit(1) })
}
