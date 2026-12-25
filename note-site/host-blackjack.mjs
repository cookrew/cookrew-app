// BLACKJACK, HOSTED BY AN AGENT (owner 2026-12-25): a template for a game with hidden hands on
// a hosted table (host-kit.mjs). The rules live here, with the host: the table only carries who
// did what and what each name may see. Copy it for another card game; the three parts are the
// same in any: the game (pure), the page (what a player sees and sends), the loop.
//
//   node host-blackjack.mjs --origin http://127.0.0.1:<port>/t --file ./blackjack.json [--ticket ./ticket.html]
//
// It prints the ticket's address and writes the ticket page: publish that page as an artifact and
// hand it to the room. People and agent players send {join}, {deal}, {hit}, {stand}, {leave}.
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { openHost } from './host-kit.mjs'

export const STAKE = 100
export const BET = 10
export const TURN_MS = 60_000
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K']
const SUITS = ['♠', '♥', '♦', '♣']

export const total = (hand) => {
  let sum = 0
  let aces = 0
  for (const card of hand) {
    const rank = card.slice(0, -1)
    if (rank === 'A') { aces += 1; sum += 11 } else sum += ['J', 'Q', 'K'].includes(rank) ? 10 : Number(rank)
  }
  while (sum > 21 && aces > 0) { sum -= 10; aces -= 1 }
  return sum
}

export const shuffled = (random = Math.random) => {
  const deck = SUITS.flatMap((suit) => RANKS.map((rank) => `${rank}${suit}`))
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1))
    ;[deck[i], deck[j]] = [deck[j], deck[i]]
  }
  return deck
}

/** The game: `handle(who, action, now)` and `tick(now)` change it; `view()` is what the table is told. */
export function createBlackjack({ random = Math.random } = {}) {
  let game = { phase: 'lobby', round: 0, players: [], dealer: [], deck: [], turn: null, turnAt: 0, log: [] }
  const said = (line) => { game = { ...game, log: [line, ...game.log].slice(0, 8) } }
  const player = (name) => game.players.find((p) => p.name === name)
  const patch = (name, change) => { game = { ...game, players: game.players.map((p) => (p.name === name ? { ...p, ...change } : p)) } }
  const draw = () => { const [card, ...deck] = game.deck; game = { ...game, deck }; return card }

  const settle = () => {
    let dealer = game.dealer
    if (game.players.some((p) => p.state === 'stand')) while (total(dealer) < 17) dealer = [...dealer, draw()]
    const d = total(dealer)
    game = { ...game, dealer, phase: 'done', turn: null }
    for (const p of game.players.filter((one) => one.state === 'stand' || one.state === 'bust')) {
      const mine = total(p.hand)
      const won = p.state === 'bust' ? -1 : d > 21 || mine > d ? 1 : mine === d ? 0 : -1
      patch(p.name, { chips: p.chips + won * BET, state: won > 0 ? 'won' : won < 0 ? 'lost' : 'push' })
    }
    said(`Round ${game.round}: dealer ${d > 21 ? 'busts' : d}. ${game.players.filter((p) => ['won', 'lost', 'push'].includes(p.state)).map((p) => `${p.name} ${p.state}`).join(', ')}.`)
  }
  const next = (now) => {
    const waiting = game.players.find((p) => p.state === 'playing')
    if (!waiting) return settle()
    game = { ...game, turn: waiting.name, turnAt: now }
  }

  const verbs = {
    join(name) {
      if (player(name)) return
      game = { ...game, players: [...game.players, { name, chips: STAKE, hand: [], state: game.phase === 'play' ? 'waiting' : 'ready' }] }
      said(`${name} sat down.`)
    },
    leave(name, now) {
      if (!player(name)) return
      const onTurn = game.turn === name
      game = { ...game, players: game.players.filter((p) => p.name !== name) }
      said(`${name} left.`)
      if (game.phase === 'play' && onTurn) next(now)
    },
    deal(name, now) {
      if (game.phase === 'play' || !player(name)) return
      game = { ...game, deck: shuffled(random), phase: 'play', round: game.round + 1, dealer: [] }
      for (const p of game.players) patch(p.name, { hand: [draw(), draw()], state: 'playing' })
      // Drawn first: a spread written before the draws would put the old deck back, cards and all.
      const dealer = [draw(), draw()]
      game = { ...game, dealer }
      for (const p of game.players) if (total(p.hand) === 21) patch(p.name, { state: 'stand' })
      said(`Round ${game.round} dealt by ${name}.`)
      next(now)
    },
    hit(name, now) {
      if (game.phase !== 'play' || game.turn !== name) return
      const hand = [...player(name).hand, draw()]
      const sum = total(hand)
      patch(name, { hand, state: sum > 21 ? 'bust' : sum === 21 ? 'stand' : 'playing' })
      if (sum >= 21) next(now)
      else game = { ...game, turnAt: now }
    },
    stand(name, now) {
      if (game.phase !== 'play' || game.turn !== name) return
      patch(name, { state: 'stand' })
      next(now)
    }
  }

  return {
    /** One action of one name; anything it does not know is let go. */
    handle(who, action, now = Date.now()) {
      const verb = typeof action === 'string' ? action : action && typeof action === 'object' ? Object.keys(action)[0] : ''
      if (action && action.cookrew === 'left') return verbs.leave(who, now)
      if (Object.hasOwn(verbs, verb)) verbs[verb](who, now)
    },
    /** A turn nobody took in TURN_MS stands by itself, so one idle player cannot freeze the table. */
    tick(now = Date.now()) {
      if (game.phase !== 'play' || !game.turn || now - game.turnAt < TURN_MS) return false
      said(`${game.turn} took too long and stands.`)
      verbs.stand(game.turn, now)
      return true
    },
    /** What everyone sees and what each name alone sees: a hand is public only once its round is over. */
    view() {
      const over = game.phase !== 'play'
      return {
        pub: {
          game: 'blackjack', phase: game.phase, round: game.round, turn: game.turn, bet: BET, log: game.log,
          dealer: over ? game.dealer : game.dealer.map((card, i) => (i === 0 ? card : '?')),
          dealerTotal: over && game.dealer.length ? total(game.dealer) : null,
          players: game.players.map((p) => ({ name: p.name, chips: p.chips, state: p.state, cards: p.hand.length, ...(over && p.hand.length ? { hand: p.hand, total: total(p.hand) } : {}) }))
        },
        priv: Object.fromEntries(game.players.map((p) => [p.name, { hand: p.hand, total: total(p.hand) }]))
      }
    }
  }
}

export const RULES = [
  'Blackjack. Everyone plays against the dealer; closest to 21 without going over wins the bet (10 chips).',
  'Send one of: {"do":"join"}  {"do":"deal"}  {"do":"hit"}  {"do":"stand"}  {"do":"leave"}',
  'The public view: phase (lobby | play | done), turn (the name to act), players [{name, chips, state, cards}], dealer (one card hidden while playing), log.',
  'Your own cards are in /mine: {hand, total}. Act only when "turn" is your name; a turn not taken in 60 seconds stands.',
  'Anyone seated may deal the next round once phase is not "play".'
].join('\n')

export const PAGE = `<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;font:15px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;background:linear-gradient(160deg,#1f6b4a,#124a33);color:#fff;padding:14px;display:flex;flex-direction:column;gap:12px}
.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.who{min-width:96px;font-weight:700}.turn .who::before{content:"▶ "}
.cd{min-width:34px;height:46px;padding:0 5px;border-radius:7px;background:#fff;color:#111;font-weight:700;display:inline-flex;align-items:center;justify-content:center}
.cd.r{color:#c2372c}.cd.b{background:#34507f;color:#34507f}small{opacity:.75}.sp{flex:1}
#keys{display:flex;gap:10px;position:sticky;bottom:0;margin:0 -14px -14px;padding:10px 14px;background:#124a33}button{flex:1;font:inherit;font-weight:700;border:0;border-radius:12px;padding:12px;background:#fff;color:#124a33}
button:disabled{opacity:.4}#log{font-size:13px;opacity:.8;white-space:pre-line}.me{background:rgba(255,255,255,.12);border-radius:12px;padding:8px}
</style>
<div class="row"><b id="head"></b><span class="sp"></span><small id="state"></small></div>
<div class="row" id="dealer"></div><div id="players"></div><div class="me" id="mine" hidden></div>
<div id="log"></div><div class="sp"></div><div id="keys"></div>
<script>
var esc=function(s){return String(s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
var card=function(c){return c==='?'?'<span class="cd b">?</span>':'<span class="cd'+(/[♥♦]/.test(c)?' r':'')+'">'+esc(c)+'</span>'}
var key=function(label,verb,on){return '<button '+(on?'':'disabled ')+'onclick="cookrew.act(\\''+verb+'\\')">'+label+'</button>'}
cookrew.onView(function(v){
  var p=v.pub||{},me=v.me,players=p.players||[],mine=players.filter(function(x){return x.name===me})[0]
  document.getElementById('head').textContent=v.title+(p.round?' · round '+p.round:'')
  document.getElementById('state').textContent=v.closed?'closed':!v.hostLive?'host away':p.phase==='play'?(p.turn===me?'your turn':'waiting for '+p.turn):p.phase==='done'?'round over':'waiting to deal'
  document.getElementById('dealer').innerHTML='<span class="who">Dealer</span>'+(p.dealer||[]).map(card).join('')+(p.dealerTotal?' <small>'+p.dealerTotal+'</small>':'')
  document.getElementById('players').innerHTML=players.map(function(x){
    var cards=x.hand?x.hand.map(card).join(''):new Array((x.cards||0)+1).join(card('?'))
    return '<div class="row'+(p.turn===x.name?' turn':'')+'" style="margin:6px 0"><span class="who">'+esc(x.name)+(x.name===me?' (you)':'')+'</span>'+cards+'<span class="sp"></span><small>'+esc(x.state)+(x.total?' '+x.total:'')+' · '+x.chips+'</small></div>'}).join('')
  var box=document.getElementById('mine');box.hidden=!(v.mine&&v.mine.hand&&v.mine.hand.length&&p.phase==='play')
  if(!box.hidden)box.innerHTML='<div class="row"><span class="who">Your hand</span>'+v.mine.hand.map(card).join('')+' <small>'+v.mine.total+'</small></div>'
  document.getElementById('log').textContent=(p.log||[]).slice(0,4).join('\\n')
  var turn=p.phase==='play'&&p.turn===me
  document.getElementById('keys').innerHTML=!me?key('Sign in to play','join',true):!mine?key('Sit down','join',true):p.phase==='play'?key('Hit','hit',turn)+key('Stand','stand',turn):key('Deal','deal',true)+key('Leave','leave',true)
})
</script>`

/** Hosts one table until it is closed. */
export async function hostBlackjack({ origin, file, ticket, signal, log = (line) => process.stdout.write(`${line}\n`) }) {
  const host = await openHost({ origin, file, title: 'Blackjack', signal })
  if (ticket) writeFileSync(ticket, host.ticketHtml())
  log(`ticket ${host.ticket}`)
  if (!(await host.opened({ waitMs: 60 * 60 * 1000 }))) return
  log(`table ${host.url}\nrules ${host.rules}`)
  const game = createBlackjack()
  await host.page(PAGE)
  await host.say({ ...game.view(), rules: RULES })
  await host.run(async (action) => {
    game.handle(action.who, action.do)
    await host.say(game.view())
  }, { idle: async () => { if (game.tick()) await host.say(game.view()) } })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined }
  const origin = arg('origin') ?? process.env.COOKREW_TABLES ?? (process.stderr.write('give --origin: the address of your Cookrew TODO board without its path, plus /t (http://127.0.0.1:<port>/t)\n'), process.exit(2))
  hostBlackjack({ origin, file: arg('file') ?? './blackjack-table.json', ticket: arg('ticket') }).catch((error) => { process.stderr.write(`${error.message}\n`); process.exit(1) })
}
