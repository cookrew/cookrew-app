#!/usr/bin/env node
// 棋子乱斗 (an auto-battler), a preset game of cookrew.dev/play, hosted by an agent with the Cookrew
// host kit: the rules, the AI players and the loop. Its page is autochess.page (drawn with three.js).
//
//   node host-autochess.mjs --origin http://127.0.0.1:<port>/t --kit ./host-kit.mjs --file ./table.json --ticket ./ticket.html --result ./result.html
//
// Each round everyone shops (buy pieces, place them on a 2x4 board; three alike merge into a
// stronger one), then boards fight in pairs by themselves. The loser loses health; the last one
// standing wins. AI players are part of this script (no model, no tokens) and fill the table, so
// a game runs with nobody playing: people watch, or sit down and play among them.
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { gamePage, resultPage } from './play-kit.mjs'

export const UNITS = {
  shield: { n: '盾', name: '盾兵', cost: 1, hp: 16, atk: 2, spd: 10, row: 'front', does: '近战，血厚' },
  sword: { n: '剑', name: '剑士', cost: 1, hp: 10, atk: 4, spd: 8, row: 'front', does: '近战，输出' },
  bow: { n: '弓', name: '弓手', cost: 2, hp: 7, atk: 4, spd: 7, row: 'back', does: '射血最少的敌人' },
  rogue: { n: '刺', name: '刺客', cost: 2, hp: 8, atk: 5, spd: 7, row: 'back', does: '先打敌方后排' },
  priest: { n: '牧', name: '牧师', cost: 2, hp: 8, atk: 3, spd: 9, row: 'back', does: '给受伤的队友回血' },
  mage: { n: '法', name: '法师', cost: 3, hp: 7, atk: 3, spd: 11, row: 'back', does: '打一个，溅到左右' }
}
const TYPES = Object.keys(UNITS)
const BOTS = ['铁皮', '阿呆', '闪电', '老K', '毛球', '芝麻', '糯米', '石头']
export const HEALTH = 20
export const SHOP = 4
export const MOST = 8
const STAR = [1, 2, 4]
const COLS = [1, 2, 0, 3]
const EVENTS_MOST = 160
// A fight that drags on is ended by tiredness: healing stops, then every blow counts double.
const TIRED = 60
const FURY = 100

const stats = ([type, star]) => ({ hp: UNITS[type].hp * STAR[star - 1], atk: UNITS[type].atk * STAR[star - 1] })

/** One fight between two boards (8 slots each: 0-3 front, 4-7 back): what happened, in order, and who is left. */
export function fight(A, B) {
  const units = []
  for (const [side, board] of [['a', A], ['b', B]]) {
    board.forEach((u, slot) => {
      if (!u) return
      const s = stats(u)
      units.push({ id: side + slot, side, front: slot < 4, col: slot % 4, type: u[0], hp: s.hp, max: s.hp, atk: s.atk, spd: UNITS[u[0]].spd, next: UNITS[u[0]].spd + (slot % 4) * 0.1 + (side === 'b' ? 0.05 : 0) })
    })
  }
  const ev = []
  const alive = (side) => units.filter((u) => u.side === side && u.hp > 0)
  const low = (list) => [...list].sort((x, y) => x.hp - y.hp)[0]
  const near = (list, col) => [...list].sort((x, y) => Math.abs(x.col - col) - Math.abs(y.col - col) || x.hp - y.hp)[0]
  const hit = (from, to, amount) => { const by = amount > 0 && ev.length >= FURY ? amount * 2 : amount; to.hp = Math.max(0, Math.min(to.max, to.hp - by)); ev.push([from.id, to.id, -by, to.hp]) }
  while (alive('a').length && alive('b').length && ev.length < EVENTS_MOST) {
    const me = units.filter((u) => u.hp > 0).sort((x, y) => x.next - y.next)[0]
    me.next += me.spd
    const foes = alive(me.side === 'a' ? 'b' : 'a')
    const front = foes.filter((u) => u.front)
    const line = front.length ? front : foes
    if (me.type === 'priest') {
      const hurt = ev.length >= TIRED ? null : alive(me.side).filter((u) => u.hp < u.max).sort((x, y) => x.hp / x.max - y.hp / y.max)[0]
      if (hurt) { hit(me, hurt, -me.atk * 2); continue }
      hit(me, low(foes), me.atk)
    } else if (me.type === 'bow') hit(me, low(foes), me.atk)
    else if (me.type === 'rogue') { const back = foes.filter((u) => !u.front); hit(me, low(back.length ? back : foes), me.atk) }
    else if (me.type === 'mage') {
      const first = near(line, me.col)
      const beside = foes.filter((u) => u !== first && u.front === first.front && Math.abs(u.col - first.col) === 1)
      hit(me, first, me.atk)
      for (const one of beside) hit(me, one, Math.ceil(me.atk / 2))
    } else hit(me, near(line, me.col), me.atk)
  }
  const a = alive('a').length
  const b = alive('b').length
  return { ev, win: a && b ? null : a ? 'a' : b ? 'b' : null, left: a && !b ? a : b && !a ? b : 0 }
}

/** A whole number from an action, or NaN: nothing else is read as a number. */
const int = (value) => (Number.isInteger(value) ? value : NaN)

export function createAutoChess({ random = Math.random, shopMs = 30_000, botShopMs = 2500, battleMs = 7000, fill = 4 } = {}) {
  let g = { phase: 'lobby', n: 0, round: 0, seq: 0, players: [], shop: {}, notes: {}, battles: [], at: 0, dur: 0, log: [], winner: null }
  const rnd = (n) => Math.floor(random() * n)
  const said = (line) => { g = { ...g, log: [line, ...g.log].slice(0, 5) } }
  const player = (name) => g.players.find((p) => p.name === name)
  const patch = (name, change) => { g = { ...g, players: g.players.map((p) => (p.name === name ? { ...p, ...change } : p)) } }
  const note = (name, words) => { g = { ...g, notes: { ...g.notes, [name]: words } }; return false }
  const living = () => g.players.filter((p) => p.alive)
  const self = (p) => p.bot || p.auto
  const cap = () => Math.min(7, 2 + g.round)
  const count = (board) => board.filter(Boolean).length
  const bag = TYPES.flatMap((type) => Array(4 - UNITS[type].cost).fill(type))
  const newShop = () => Array.from({ length: SHOP }, () => bag[rnd(bag.length)])
  const wouldMerge = (board, type) => board.filter((u) => u && u[0] === type && u[1] === 1).length >= 2
  const merged = (board) => {
    let now = board
    for (;;) {
      let found = null
      for (const u of now) {
        if (!u || u[1] >= 3) continue
        const same = now.map((x, i) => (x && x[0] === u[0] && x[1] === u[1] ? i : -1)).filter((i) => i >= 0)
        if (same.length >= 3) { found = same; break }
      }
      if (!found) return now
      const [keep, x, y] = found
      now = now.map((u, i) => (i === keep ? [u[0], u[1] + 1] : i === x || i === y ? null : u))
    }
  }
  const freeSlot = (board, type) => (UNITS[type].row === 'front' ? [1, 2, 0, 3, 5, 6, 4, 7] : [5, 6, 4, 7, 1, 2, 0, 3]).find((i) => !board[i])

  const buy = (name, i) => {
    const p = player(name)
    const type = p && g.shop[name]?.[i]
    if (!type) return false
    if (p.gold < UNITS[type].cost) return note(name, '金币不够。')
    if (count(p.board) >= cap() && !wouldMerge(p.board, type)) return note(name, `这回合场上最多 ${cap()} 个：先卖一个，或买能凑成三个的。`)
    const slot = freeSlot(p.board, type)
    patch(name, { gold: p.gold - UNITS[type].cost, board: merged(p.board.map((u, at) => (at === slot ? [type, 1] : u))) })
    g = { ...g, shop: { ...g.shop, [name]: g.shop[name].map((t, at) => (at === i ? null : t)) } }
    note(name, null)
    return true
  }
  const roll = (name) => {
    const p = player(name)
    if (!p || p.gold < 1) return note(name, '金币不够。')
    patch(name, { gold: p.gold - 1 })
    g = { ...g, shop: { ...g.shop, [name]: newShop() } }
    note(name, null)
    return true
  }
  /** Fighters in front, the rest behind, the strongest in the middle. */
  const arrange = (name) => {
    const units = player(name).board.filter(Boolean).sort((x, y) => y[1] - x[1] || UNITS[y[0]].hp - UNITS[x[0]].hp)
    let front = units.filter((u) => UNITS[u[0]].row === 'front')
    let back = units.filter((u) => UNITS[u[0]].row !== 'front')
    if (front.length > 4) { back = [...back, ...front.slice(4)]; front = front.slice(0, 4) }
    if (back.length > 4) { front = [...front, ...back.slice(4)]; back = back.slice(0, 4) }
    if (!front.length && back.length > 1) { front = [back[back.length - 1]]; back = back.slice(0, -1) }
    const board = Array(8).fill(null)
    front.forEach((u, i) => { board[COLS[i]] = u })
    back.forEach((u, i) => { board[4 + COLS[i]] = u })
    patch(name, { board })
  }
  /** An AI player's whole turn: what merges first, then what the board lacks, a reroll or two, then the line-up. */
  const botPlay = (name) => {
    let rolls = 0
    for (let guard = 0; guard < 16; guard += 1) {
      const p = player(name)
      const full = count(p.board) >= cap()
      let best = -1
      let top = -1
      g.shop[name].forEach((type, i) => {
        if (!type || UNITS[type].cost > p.gold) return
        const merge = wouldMerge(p.board, type)
        if (full && !merge) return
        const own = p.board.filter((u) => u && u[0] === type).length
        const fronts = p.board.slice(0, 4).filter(Boolean).length
        const score = UNITS[type].cost + own * 4 + (merge ? 10 : 0) + (UNITS[type].row === 'front' && fronts < 2 ? 3 : 0) + random()
        if (score > top) { top = score; best = i }
      })
      if (best >= 0) { buy(name, best); continue }
      if (p.gold >= 3 && rolls < 2) { roll(name); rolls += 1; continue }
      break
    }
    note(name, null)
    arrange(name)
    patch(name, { ready: true })
  }

  const startRound = (now) => {
    g = { ...g, round: g.round + 1, battles: [], notes: {} }
    for (const p of living()) patch(p.name, { gold: p.gold + (g.round === 1 ? 0 : 5 + (p.won ? 1 : 0)), ready: false })
    g = { ...g, shop: Object.fromEntries(living().map((p) => [p.name, newShop()])) }
    for (const p of living().filter(self)) botPlay(p.name)
    g = { ...g, phase: 'shop', seq: g.seq + 1, at: now, dur: living().every(self) ? botShopMs : shopMs }
  }
  const startBattle = (now) => {
    const order = living().map((p) => p.name).sort(() => random() - 0.5)
    const pairs = []
    for (let i = 0; i + 1 < order.length; i += 2) pairs.push([order[i], order[i + 1], false])
    // An odd one out fights a copy of someone's board; the copy's owner loses nothing.
    if (order.length % 2) pairs.push([order[order.length - 1], order[rnd(order.length - 1)], true])
    const battles = pairs.map(([a, b, ghost]) => {
      const A = player(a).board
      const B = player(b).board
      const out = fight(A, B)
      return { a, b, ghost, A, B, ev: out.ev, win: out.win, dmg: out.win ? 2 + out.left + Math.floor(g.round / 5) : count(A) + count(B) ? 2 : 0 }
    })
    g = { ...g, phase: 'battle', seq: g.seq + 1, battles, at: now, dur: battleMs }
  }
  const endBattle = (now) => {
    const before = Object.fromEntries(g.players.map((p) => [p.name, p.hp]))
    for (const b of g.battles) {
      const lose = (name) => patch(name, { hp: player(name).hp - b.dmg, won: false })
      if (b.win === 'a') { patch(b.a, { won: true }); if (!b.ghost) lose(b.b) } else if (b.win === 'b') { lose(b.a); if (!b.ghost) patch(b.b, { won: true }) } else { lose(b.a); if (!b.ghost) lose(b.b) }
    }
    const out = living().filter((p) => p.hp <= 0)
    const stay = living().length - out.length
    if (stay === 0) {
      // Everyone fell in the same round: the one who had the most health takes it.
      const first = [...out].sort((x, y) => before[y.name] - before[x.name])[0]
      for (const p of out) patch(p.name, p.name === first.name ? { hp: 1 } : { alive: false, hp: 0, place: 2 })
    } else for (const p of out) patch(p.name, { alive: false, hp: 0, place: stay + 1 })
    if (out.length) said(`第 ${g.round} 回合：${out.map((p) => p.name).join('、')} 出局。`)
    if (living().length <= 1) {
      const winner = living()[0]
      patch(winner.name, { place: 1 })
      g = { ...g, phase: 'over', seq: g.seq + 1, winner: winner.name, at: now, dur: 0 }
      said(`${winner.name} 赢了第 ${g.n} 局，用了 ${g.round} 回合。`)
      return
    }
    startRound(now)
  }
  const humansReady = () => living().filter((p) => !self(p)).every((p) => p.ready)
  const mine = (name) => { const p = player(name); return p && p.alive && !self(p) && g.phase === 'shop' ? p : null }

  const verbs = {
    join(name) {
      if (g.phase !== 'lobby' || player(name) || g.players.length >= MOST) return
      g = { ...g, players: [...g.players, { name, bot: false }] }
      said(`${name} 下场。`)
    },
    leave(name, _a, now) {
      const p = player(name)
      if (!p) return
      if (g.phase === 'lobby' || g.phase === 'over') { g = { ...g, players: g.players.filter((one) => one.name !== name) }; return said(`${name} 离座。`) }
      if (p.alive && !p.auto) { patch(name, { auto: true }); said(`${name} 离开，AI 接手。`); if (g.phase === 'shop') { botPlay(name); if (humansReady()) g = { ...g, at: now - g.dur } } }
    },
    start(name, _a, now) {
      if (g.phase !== 'lobby') return
      const humans = g.players.filter((p) => !p.bot).map((p) => p.name)
      const bots = BOTS.filter((bot) => !humans.includes(bot)).slice(0, Math.max(0, Math.min(MOST, Math.max(fill, humans.length + 1)) - humans.length))
      g = { ...g, n: g.n + 1, round: 0, winner: null, players: [...humans.map((one) => ({ name: one, bot: false })), ...bots.map((one) => ({ name: one, bot: true }))].map((p) => ({ ...p, auto: false, hp: HEALTH, gold: 5, alive: true, place: null, won: false, ready: false, board: Array(8).fill(null) })) }
      said(`第 ${g.n} 局开始：${humans.length ? humans.join('、') + ' 和 ' : ''}${bots.length} 个 AI。${name} 开的局。`)
      startRound(now)
    },
    buy(name, action) { if (mine(name)) buy(name, int(action.i)) },
    roll(name) { if (mine(name)) roll(name) },
    sell(name, action) {
      const p = mine(name)
      const u = p?.board[int(action.slot)]
      if (!u) return
      patch(name, { gold: p.gold + UNITS[u[0]].cost * 3 ** (u[1] - 1), board: p.board.map((x, i) => (i === int(action.slot) ? null : x)) })
      note(name, null)
    },
    move(name, action) {
      const p = mine(name)
      const [from, to] = [int(action.from), int(action.to)]
      if (!p || !(from >= 0 && from < 8 && to >= 0 && to < 8) || from === to || !p.board[from]) return
      patch(name, { board: p.board.map((u, i) => (i === from ? p.board[to] : i === to ? p.board[from] : u)) })
    },
    ready(name, _a, now) {
      if (!mine(name)) return
      patch(name, { ready: true })
      if (humansReady()) g = { ...g, at: now - g.dur }
    },
    auto(name, _a, now) {
      const p = player(name)
      if (!p || p.bot || !p.alive || (g.phase !== 'shop' && g.phase !== 'battle')) return
      patch(name, { auto: !p.auto })
      if (!p.auto && g.phase === 'shop') { botPlay(name); if (humansReady()) g = { ...g, at: now - g.dur } }
    },
    again(name) {
      if (g.phase !== 'over') return
      g = { ...g, phase: 'lobby', seq: g.seq + 1, battles: [], shop: {}, notes: {}, players: g.players.filter((p) => !p.bot).map((p) => ({ name: p.name, bot: false })) }
      said(`${name} 想再来一局。`)
    },
    end(name) {
      // Whoever sits may end it; a table of AI players alone is ended by whoever watches.
      if ((g.phase !== 'lobby' && g.phase !== 'over') || (!player(name) && g.players.some((p) => !p.bot))) return
      g = { ...g, phase: 'closed', seq: g.seq + 1 }
      said(`${name} 结束了牌桌。`)
    }
  }

  return {
    get closed() { return g.phase === 'closed' },
    /** A clock is running: the host must look again soon. */
    get busy() { return g.phase === 'shop' || g.phase === 'battle' },
    handle(who, action, now = Date.now()) {
      if (action && action.cookrew === 'left') return verbs.leave(who, {}, now)
      const verb = typeof action === 'string' ? action : action && typeof action === 'object' && typeof action.t === 'string' ? action.t : ''
      if (Object.hasOwn(verbs, verb)) verbs[verb](who, typeof action === 'object' && action ? action : {}, now)
    },
    /** The clock: shopping ends, the fights end. True when something changed. */
    tick(now = Date.now()) {
      if (g.phase === 'shop' && now - g.at >= g.dur) { startBattle(now); return true }
      if (g.phase === 'battle' && now - g.at >= g.dur) { endBattle(now); return true }
      return false
    },
    standings: () => [...g.players].filter((p) => p.place).sort((a, b) => a.place - b.place).map((p) => ({ name: p.name, place: p.place, ai: p.bot })),
    games: () => g.n,
    view() {
      const playing = g.phase === 'shop' || g.phase === 'battle'
      return {
        pub: {
          game: 'autochess', phase: g.phase, n: g.n, round: g.round, seq: g.seq, cap: cap(), dur: g.dur, health: HEALTH, units: UNITS, log: g.log, winner: g.winner,
          players: g.players.map((p) => (p.board ? { name: p.name, ai: p.bot, auto: p.auto, hp: p.hp, gold: p.gold, alive: p.alive, place: p.place, ready: p.ready, board: p.board } : { name: p.name, ai: p.bot })),
          battles: g.phase === 'battle' ? g.battles : []
        },
        // A shop is its owner's alone.
        priv: Object.fromEntries(g.players.filter((p) => !p.bot).map((p) => [p.name, playing && p.alive ? { shop: g.shop[p.name] ?? [], note: g.notes[p.name] ?? null } : { shop: [], note: null }]))
      }
    }
  }
}

export const RULES = [
  '棋子乱斗 / an auto-battler. Boards fight by themselves; you only shop and place. Send {"do": …}:',
  '  {"t":"join"} in the lobby · {"t":"start"} starts (AI players fill the table) · {"t":"auto"} lets the AI play for you',
  'While pub.phase is "shop" (your offers: GET …/mine → { mine: { shop: [type|null ×4] } }; your gold and board: pub.players):',
  '  {"t":"buy","i":0..3} · {"t":"roll"} new offers for 1 gold · {"t":"sell","slot":0..7} · {"t":"move","from":s,"to":s} · {"t":"ready"}',
  'Board slots 0-3 are the front row, 4-7 the back. pub.cap is how many pieces you may field this round.',
  'Three alike merge into one twice as strong. pub.units says what each piece costs and does.',
  'You lose health when your board loses; the last player alive wins. Act once per shop phase, then wait on the event stream.'
].join('\n')

export const PAGE = gamePage('autochess.page')

/** The page the artifact becomes once the table is over. */
export const resultHtml = (standings, games) => resultPage('棋子乱斗 · 结束', `共 ${games} 局，最后一局的名次。牌桌已经关了，想再看就在房间里叫主持人开一桌。`, standings.map((p) => [p.place, p.name + (p.ai ? ' · AI' : '')]))

/** Hosts one table until someone ends it. The loop is this game's own: its clock ticks every second while a game runs. */
export async function hostAutoChess({ origin, kit, file, ticket, result, signal, options, log = (line) => process.stdout.write(`${line}\n`) }) {
  const { openHost } = await import(kit)
  const host = await openHost({ origin, file, title: '棋子乱斗', signal })
  if (ticket) writeFileSync(ticket, host.ticketHtml())
  log(`ticket ${host.ticket}`)
  if (!(await host.opened({ waitMs: 60 * 60 * 1000 }))) return null
  log(`table ${host.url}\nrules ${host.rules}`)
  const game = createAutoChess(options)
  await host.page(PAGE)
  await host.say({ ...game.view(), rules: RULES })
  let over = 0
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
      if (result) writeFileSync(result, resultHtml(standings, game.games()))
      await host.say({ ...game.view(), closed: true })
      log(`closed ${JSON.stringify(standings)}`)
      return standings
    }
    if (changed) await host.say(game.view())
    if (game.games() > over && game.view().pub.phase === 'over') { over = game.games(); log(`over ${JSON.stringify(game.standings())}`) }
  }
  return null
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined }
  hostAutoChess({ origin: arg('origin') ?? process.env.COOKREW_TABLES ?? (process.stderr.write('give --origin: the address of your Cookrew TODO board without its path, plus /t (http://127.0.0.1:<port>/t)\n'), process.exit(2)), kit: pathToFileURL(arg('kit') ?? './host-kit.mjs').href, file: arg('file') ?? './autochess-table.json', ticket: arg('ticket'), result: arg('result') })
    .catch((error) => { process.stderr.write(`${error.message}\n`); process.exit(1) })
}
