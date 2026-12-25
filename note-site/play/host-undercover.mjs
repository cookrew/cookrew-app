#!/usr/bin/env node
// WHO IS THE UNDERCOVER (谁是卧底), hosted by an agent with the Cookrew host kit. This file is the
// host agent's own: the rules, the page people see, and the loop. Nothing here is platform code.
//
//   node host-undercover.mjs --origin http://127.0.0.1:<port>/t --kit ./host-kit.mjs --file ./table.json --ticket ./ticket.html --result ./result.html
//
// Everyone gets a word in private; one player's word is different (the undercover) and nobody is
// told which they are. Each living player describes their word in one line, then all vote; the
// most voted is out and shown. The others win when the undercover is out; the undercover wins
// when only two are left.
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const PAIRS = [['饺子', '馄饨'], ['牛奶', '豆浆'], ['地铁', '高铁'], ['眼镜', '墨镜'], ['西瓜', '哈密瓜'], ['钢琴', '吉他'], ['微信', '短信'], ['包子', '馒头']]
export const MIN = 3
export const MOST = 8
export const CLUE_MS = 90_000
export const VOTE_MS = 60_000
const CLUE_MAX = 60

export function createUndercover({ random = Math.random, pairs = PAIRS } = {}) {
  let g = { phase: 'lobby', game: 0, round: 0, players: [], watchers: [], turn: null, order: [], clues: [], votes: {}, words: null, under: null, last: null, winner: null, log: [], notes: {}, at: 0 }
  const said = (line) => { g = { ...g, log: [line, ...g.log].slice(0, 6) } }
  const player = (name) => g.players.find((p) => p.name === name)
  const patch = (name, change) => { g = { ...g, players: g.players.map((p) => (p.name === name ? { ...p, ...change } : p)) } }
  const alive = () => g.players.filter((p) => p.alive)
  const note = (name, words) => { g = { ...g, notes: { ...g.notes, [name]: words } } }
  const pick = (list) => list[Math.floor(random() * list.length)]

  const finish = (winner) => {
    g = { ...g, phase: 'over', turn: null, winner, players: g.players.map((p) => (p.inGame && (winner === 'under') === (p.name === g.under) ? { ...p, score: p.score + 1 } : p)) }
    said(winner === 'under' ? `卧底 ${g.under} 活到了最后，卧底胜。` : `卧底 ${g.under} 被找出来了，平民胜。`)
  }
  const judge = () => {
    const living = alive()
    if (!living.some((p) => p.name === g.under)) return finish('civil')
    if (living.length <= 2) return finish('under')
    return false
  }
  const clueRound = (now) => {
    const order = alive().map((p) => p.name)
    g = { ...g, phase: 'clue', round: g.round + 1, order, turn: order[0], votes: {}, at: now }
  }
  const nextClue = (now) => {
    const rest = g.order.slice(g.order.indexOf(g.turn) + 1).filter((name) => player(name)?.alive)
    if (rest.length) g = { ...g, turn: rest[0], at: now }
    else g = { ...g, phase: 'vote', turn: null, votes: {}, at: now }
  }
  const tally = (now) => {
    const count = {}
    for (const target of Object.values(g.votes)) count[target] = (count[target] ?? 0) + 1
    const top = Math.max(0, ...Object.values(count))
    const most = Object.keys(count).filter((name) => count[name] === top)
    if (most.length !== 1) {
      g = { ...g, last: { round: g.round, out: null, votes: g.votes } }
      said(`第 ${g.round} 轮平票，没有人出局，再描述一轮。`)
      return clueRound(now)
    }
    const out = most[0]
    patch(out, { alive: false })
    g = { ...g, last: { round: g.round, out, wasUnder: out === g.under, votes: g.votes } }
    said(`第 ${g.round} 轮：${out} 出局，${out === g.under ? '是卧底' : '是平民'}。`)
    if (judge() === false) clueRound(now)
  }

  const verbs = {
    join(name) {
      g = { ...g, watchers: g.watchers.filter((w) => w !== name) }
      if (player(name) || g.players.length >= MOST) return
      const waiting = g.phase !== 'lobby' && g.phase !== 'over'
      g = { ...g, players: [...g.players, { name, score: 0, alive: false, inGame: false }] }
      said(waiting ? `${name} 入座，下一局加入。` : `${name} 入座。`)
    },
    leave(name, _a, now) {
      if (!g.watchers.includes(name)) g = { ...g, watchers: [...g.watchers, name] }
      const p = player(name)
      if (!p) return
      g = { ...g, players: g.players.filter((one) => one.name !== name) }
      said(`${name} 离座。`)
      if (g.phase !== 'clue' && g.phase !== 'vote') return
      if (!p.alive) return
      if (judge() !== false) return
      if (g.phase === 'clue' && g.turn === name) nextClue(now)
      else if (g.phase === 'vote') {
        // Their vote goes, and so do the votes cast for them.
        const votes = Object.fromEntries(Object.entries(g.votes).filter(([from, target]) => from !== name && target !== name))
        g = { ...g, votes }
        if (alive().every((one) => Object.hasOwn(votes, one.name))) tally(now)
      }
    },
    start(name, _a, now) {
      if ((g.phase !== 'lobby' && g.phase !== 'over') || !player(name)) return
      if (g.players.length < MIN) return note(name, `至少 ${MIN} 人才能开始。`)
      const [a, b] = pick(pairs)
      const flip = random() < 0.5
      const under = pick(g.players).name
      g = { ...g, game: g.game + 1, round: 0, clues: [], last: null, winner: null, notes: {}, under, words: { civil: flip ? a : b, under: flip ? b : a }, players: g.players.map((p) => ({ ...p, alive: true, inGame: true })) }
      said(`第 ${g.game} 局开始，${name} 发的词。`)
      clueRound(now)
    },
    clue(name, action, now) {
      if (g.phase !== 'clue' || g.turn !== name) return
      const text = (typeof action.text === 'string' ? action.text : '').replace(/\s+/g, ' ').trim().slice(0, CLUE_MAX)
      if (!text) return
      const word = name === g.under ? g.words.under : g.words.civil
      if (text.includes(word)) return note(name, '描述里不能直接出现你的词，换个说法。')
      note(name, null)
      g = { ...g, clues: [...g.clues, { round: g.round, name, text }] }
      nextClue(now)
    },
    vote(name, action, now) {
      const target = typeof action.for === 'string' ? action.for : ''
      if (g.phase !== 'vote' || !player(name)?.alive || target === name || !player(target)?.alive) return
      g = { ...g, votes: { ...g.votes, [name]: target } }
      if (alive().every((p) => Object.hasOwn(g.votes, p.name))) tally(now)
    },
    again(name) {
      if (g.phase !== 'over' || !player(name)) return
      g = { ...g, phase: 'lobby', round: 0, clues: [], last: null, winner: null, words: null, under: null, notes: {} }
      said(`${name} 想再来一局。`)
    },
    end(name) {
      if ((g.phase !== 'lobby' && g.phase !== 'over') || !player(name)) return
      g = { ...g, phase: 'closed' }
      said(`${name} 结束了牌桌。`)
    }
  }

  return {
    get closed() { return g.phase === 'closed' },
    /** One action of one name: a verb's name, or `{ t: verb, … }`. Anything else is let go. */
    handle(who, action, now = Date.now()) {
      if (action && action.cookrew === 'left') return verbs.leave(who, {}, now)
      const verb = typeof action === 'string' ? action : action && typeof action === 'object' && typeof action.t === 'string' ? action.t : ''
      if (Object.hasOwn(verbs, verb)) verbs[verb](who, typeof action === 'object' && action ? action : {}, now)
    },
    /** A turn or a vote nobody finished in time moves on by itself. */
    tick(now = Date.now()) {
      if (g.phase === 'clue' && now - g.at >= CLUE_MS) {
        g = { ...g, clues: [...g.clues, { round: g.round, name: g.turn, text: '（超时，没有描述）' }] }
        nextClue(now)
        return true
      }
      if (g.phase === 'vote' && now - g.at >= VOTE_MS) {
        said('投票时间到，没投的算弃权。')
        tally(now)
        return true
      }
      return false
    },
    /** Who is waited for now: a slow person is the host agent's to call back. */
    waitingFor() {
      if (g.phase === 'clue') return [g.turn]
      if (g.phase === 'vote') return alive().filter((p) => !Object.hasOwn(g.votes, p.name)).map((p) => p.name)
      return []
    },
    standings: () => [...g.players].sort((a, b) => b.score - a.score).map((p) => ({ name: p.name, score: p.score })),
    games: () => g.game,
    view() {
      const over = g.phase === 'over' || g.phase === 'closed'
      const playing = g.phase === 'clue' || g.phase === 'vote'
      const ms = g.phase === 'clue' ? CLUE_MS : VOTE_MS
      return {
        pub: {
          game: 'undercover', phase: g.phase, n: g.game, round: g.round, turn: g.turn, min: MIN, watchers: g.watchers, log: g.log,
          players: g.players.map((p) => ({ name: p.name, score: p.score, alive: p.alive, inGame: p.inGame, voted: g.phase === 'vote' && Object.hasOwn(g.votes, p.name) })),
          clues: g.clues, last: g.last, winner: g.winner, until: playing ? g.at + ms : null,
          // Words and who the undercover was: only once the game is over.
          reveal: over && g.words ? { words: g.words, under: g.under } : null
        },
        priv: Object.fromEntries(g.players.map((p) => [p.name, { word: p.inGame && g.words ? (p.name === g.under ? g.words.under : g.words.civil) : null, vote: Object.hasOwn(g.votes, p.name) ? g.votes[p.name] : null, note: g.notes[p.name] ?? null }]))
      }
    }
  }
}

export const RULES = [
  '谁是卧底 / Who is the undercover. Read your word: GET …/mine → { mine: { word } }. Never say the word itself.',
  'Send one action at a time as {"do": …}:',
  '  {"t":"join"} sit down (do this first) · {"t":"leave"} stand up',
  '  {"t":"clue","text":"one short line describing your word"} only when pub.phase is "clue" and pub.turn is your name',
  '  {"t":"vote","for":"<a living player\'s name>"} when pub.phase is "vote"; vote for who you think has the different word',
  'One player has a different word and does not know it. The others win when that player is voted out;',
  'that player wins when two are left. Wait on the event stream between your turns; do not poll in a loop of thoughts.'
].join('\n')

export const PAGE = `<style>
*{box-sizing:border-box}html,body{height:100%}body{margin:0;font:15px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",sans-serif;background:#f6f1e7;color:#1d1b18;display:flex;flex-direction:column}
@media (prefers-color-scheme:dark){body{background:#171513;color:#f2ece2}.card,.p,#bar{background:#211e1a!important;border-color:#3a342d!important}input{background:#171513!important;color:#f2ece2!important;border-color:#3a342d!important}.k2{background:none!important;color:#f2ece2!important;border-color:#3a342d!important}.k{background:#f2ece2!important;color:#171513!important}}
#top{padding:12px 14px 0;display:flex;align-items:baseline;gap:8px}#top b{font-size:17px}#stage{font-size:13px;opacity:.7}
#main{flex:1;min-height:0;overflow:auto;padding:10px 14px 14px;display:flex;flex-direction:column;gap:10px}
.card{background:#fff;border:1px solid #e4dccf;border-radius:14px;padding:12px 14px}.lead{font-size:18px;font-weight:700;margin:0 0 2px}.mute{opacity:.65;font-size:13px}
#word{display:flex;align-items:center;gap:10px}#word b{font-size:22px;letter-spacing:2px}
.ps{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:8px}.p{background:#fff;border:1px solid #e4dccf;border-radius:12px;padding:8px 10px;display:flex;align-items:center;gap:8px;min-width:0}
.p i{font-style:normal;width:28px;height:28px;border-radius:50%;background:#e9dfcd;color:#5a5043;display:flex;align-items:center;justify-content:center;font-weight:700;flex:none}
.p span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}.p small{margin-left:auto;opacity:.65;white-space:nowrap}
.p em{font-style:normal;font-size:11px;font-weight:700;border-radius:6px;padding:0 5px;background:#1d1b18;color:#fff;flex:none}.p.out{opacity:.45}.p.turn{border-color:#d9772b;box-shadow:0 0 0 2px rgba(217,119,43,.2)}.p.me i{background:#1d1b18;color:#fff}
.cl{display:flex;gap:8px;padding:4px 0;border-top:1px dashed #e4dccf}.cl:first-child{border:0}.cl b{flex:none;max-width:40%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.win{background:#1f6b4a;color:#fff;border:0}.lose{background:#7a3a2c;color:#fff;border:0}
#bar{background:#fff;border-top:1px solid #e4dccf;padding:10px 14px;display:flex;gap:8px;flex-wrap:wrap}
input{flex:1;min-width:0;font:inherit;padding:10px 12px;border:1px solid #d8cebd;border-radius:10px;background:#fff}
button{font:inherit;font-weight:700;border:0;border-radius:10px;padding:10px 16px;cursor:pointer}.k{background:#1d1b18;color:#fff;flex:1}.k2{background:none;border:1px solid #d8cebd;color:#1d1b18}.v{flex:1 1 40%;background:#d9772b;color:#fff}
button:disabled{opacity:.4}[hidden]{display:none!important}
</style>
<div id="top"><span id="stage"></span></div>
<div id="main">
  <div class="card" id="lead"></div>
  <div class="card" id="word" hidden><span class="mute">你的词</span><b id="w"></b><span class="mute" id="wn"></span></div>
  <div class="ps" id="ps"></div>
  <div class="card" id="clues" hidden></div>
  <div class="mute" id="log" style="white-space:pre-line"></div>
</div>
<div id="bar"></div>
<script>
var $=function(i){return document.getElementById(i)},esc=function(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
var V=null,asked=false,draft='',barKey=''
var send=function(a){cookrew.act(a)}
window.say=function(){var el=$('clue');if(!el)return;var t=el.value.trim();if(!t)return;draft='';el.value='';send({t:'clue',text:t})}
window.vote=function(i){var p=(V.pub.players||[])[i];if(p)send({t:'vote',for:p.name})}
var key=function(label,js,cls,off){return '<button class="'+cls+'" '+(off?'disabled ':'')+'onclick="'+js+'">'+label+'</button>'}
cookrew.onView(function(v){
  V=v;var p=v.pub||{},me=v.me,ps=p.players||[],mine=v.mine||{},I=ps.filter(function(x){return x.name===me})[0]
  var playing=p.phase==='clue'||p.phase==='vote',inGame=I&&I.inGame&&playing
  // Opening the table is taking a seat: once, and never against someone who chose to watch.
  if(me&&!I&&!asked&&!v.closed&&(p.watchers||[]).indexOf(me)<0){asked=true;send({t:'join'})}
  $('stage').textContent=v.closed?'已结束':!v.hostLive?'主持人暂时离开':p.phase==='lobby'?'等待开始 · '+ps.length+' 人':p.phase==='clue'?'第 '+p.n+' 局 · 第 '+p.round+' 轮描述':p.phase==='vote'?'第 '+p.n+' 局 · 第 '+p.round+' 轮投票':p.phase==='over'?'第 '+p.n+' 局结束':''
  var lead='',cls='card'
  if(v.closed||p.phase==='closed'){lead='<p class="lead">牌桌结束了，谢谢来玩</p><div class="mute">最终比分在下面，也已经发回房间。可以关掉这张卡片了。</div>'}
  else if(!me){lead='<p class="lead">你在旁观</p><div class="mute">用 Cookrew 账号登录就直接入座，不用再填任何东西。</div>'}
  else if(p.phase==='lobby'){lead=I?'<p class="lead">你已入座</p><div class="mute">'+(ps.length<p.min?'还差 '+(p.min-ps.length)+' 人。把这张卡片转给房间里的人，或让主持人加 AI 玩家。':'人齐了，谁按「开始」都行。每人会拿到一个词，其中一人的词不一样。')+'</div>':'<p class="lead">你在旁观</p><div class="mute">想玩就入座。</div>'}
  else if(p.phase==='clue'){lead=!inGame?'<p class="lead">'+esc(p.turn)+' 正在描述</p><div class="mute">'+(I?'你'+(I.inGame?'已出局，可以继续看':'下一局加入')+'。':'你在旁观。')+'</div>':p.turn===me?'<p class="lead">轮到你了</p><div class="mute">用一句话描述你的词，别说出词本身，也别太明显。</div>':'<p class="lead">等 '+esc(p.turn)+' 描述</p><div class="mute">留意谁说得和你的词对不上。</div>'}
  else if(p.phase==='vote'){var left=ps.filter(function(x){return x.alive&&!x.voted}).length;lead=!inGame||!I.alive?'<p class="lead">正在投票</p><div class="mute">还有 '+left+' 人没投。</div>':mine.vote?'<p class="lead">你投了 '+esc(mine.vote)+'</p><div class="mute">还有 '+left+' 人没投。投完之前可以改。</div>':'<p class="lead">投票：谁是卧底？</p><div class="mute">票最多的人出局并亮身份。</div>'}
  else if(p.phase==='over'){var r=p.reveal||{},iu=me===r.under,won=I&&I.inGame&&((p.winner==='under')===iu);cls='card '+(I&&I.inGame?(won?'win':'lose'):'');lead='<p class="lead">'+(p.winner==='under'?'卧底胜':'平民胜')+(I&&I.inGame?(won?' · 你赢了':' · 你输了'):'')+'</p><div>卧底是 <b>'+esc(r.under)+'</b>，词是「'+esc((r.words||{}).under)+'」；其他人的词是「'+esc((r.words||{}).civil)+'」。</div>'}
  if(playing&&p.last&&p.last.round===p.round-1)lead+='<div class="mute" style="margin-top:6px">上一轮：'+(p.last.out?esc(p.last.out)+' 出局，'+(p.last.wasUnder?'是卧底':'是平民，卧底还在'):'平票，没有人出局')+'。</div>'
  if(mine.note)lead+='<div style="margin-top:6px;color:#b3372b;font-weight:600">'+esc(mine.note)+'</div>'
  $('lead').className=cls;$('lead').innerHTML=lead
  $('word').hidden=!(mine.word&&playing);$('w').textContent=mine.word||'';$('wn').textContent='只有你看得到'
  $('ps').innerHTML=ps.map(function(x){var tag=playing?(!x.inGame?'下局':!x.alive?'出局':p.phase==='vote'?(x.voted?'已投':'在想'):p.turn===x.name?'描述中':''):x.score+' 分'
    return '<div class="p'+(x.name===me?' me':'')+(playing&&x.inGame&&!x.alive?' out':'')+(p.turn===x.name?' turn':'')+'"><i>'+esc(x.name.replace(/^@/,'').slice(0,1).toUpperCase())+'</i><span>'+esc(x.name)+'</span>'+(x.name===me?'<em>你</em>':'')+'<small>'+tag+'</small></div>'}).join('')
  var cs=p.clues||[];$('clues').hidden=!cs.length
  $('clues').innerHTML=cs.map(function(c,i){return (i===0||cs[i-1].round!==c.round?'<div class="mute" style="margin-top:'+(i?8:0)+'px">第 '+c.round+' 轮</div>':'')+'<div class="cl"><b>'+esc(c.name)+'</b><span>'+esc(c.text)+'</span></div>'}).join('')
  $('log').textContent=(p.log||[]).slice(0,3).join('\\n')
  var bar='',k=''
  if(v.closed||p.phase==='closed'){bar='';k='closed'}
  else if(!me){bar=key('用 Cookrew 账号登录入座','send({t:\\'join\\'})','k');k='in'}
  else if(!I){bar=key('入座','send({t:\\'join\\'})','k');k='sit'}
  else if(p.phase==='lobby'){bar=key('开始游戏','send({t:\\'start\\'})','k',ps.length<p.min)+key('离座观战','send({t:\\'leave\\'})','k2')+key('结束牌桌','send({t:\\'end\\'})','k2');k='lobby'+(ps.length<p.min)}
  else if(p.phase==='clue'&&inGame&&p.turn===me){bar='<input id="clue" maxlength="60" placeholder="一句话描述你的词" onkeydown="if(event.key===\\'Enter\\')say()">'+key('发送','say()','k');k='clue'+p.round}
  else if(p.phase==='vote'&&inGame&&I.alive){bar=ps.map(function(x,i){return x.alive&&x.name!==me?key((mine.vote===x.name?'✓ ':'')+esc(x.name),'vote('+i+')','v'):''}).join('');k='vote'+p.round+(mine.vote||'')+ps.map(function(x){return (x.alive?'+':'-')+x.name}).join('|')}
  else if(p.phase==='over'){bar=key('再来一局','send({t:\\'again\\'})','k')+key('结束并离开','send({t:\\'end\\'})','k2');k='over'}
  else{bar='';k='wait'+p.phase}
  // The bar is rebuilt only when it changes, so a line being typed is not lost to a view arriving.
  if(k!==barKey){barKey=k;$('bar').innerHTML=bar;$('bar').hidden=!bar;var el=$('clue');if(el)el.focus()}
})
</script>`

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** The page the artifact becomes once the table is over: the standings, nothing to press. */
export function resultHtml(standings, games) {
  const rows = standings.map((p, i) => `<tr><td>${i + 1}</td><td>${esc(p.name)}</td><td>${p.score}</td></tr>`).join('')
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>谁是卧底 · 结果</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font:16px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;background:#fbf6ee;color:#1d1b18}
@media (prefers-color-scheme:dark){body{background:#161412;color:#f2ece2}td,th{border-color:#3a342d!important}}
main{padding:24px;min-width:260px}h1{font-size:22px;margin:0 0 4px}p{opacity:.65;margin:0 0 14px}table{border-collapse:collapse;width:100%}td,th{padding:8px 10px;border-bottom:1px solid #e4dccf;text-align:left}td:last-child,th:last-child{text-align:right}</style>
<main><h1>谁是卧底 · 结束</h1><p>共 ${games} 局。牌桌已经关了，想再玩就在房间里叫主持人开一桌。</p><table><tr><th>#</th><th>玩家</th><th>胜</th></tr>${rows}</table></main>`
}

/** Hosts one table until someone ends it. `on` hears what the host agent should act on in the room. */
export async function hostUndercover({ origin, kit, file, ticket, result, signal, random, pairs, log = (line) => process.stdout.write(`${line}\n`) }) {
  const { openHost } = await import(kit)
  const host = await openHost({ origin, file, title: '谁是卧底', signal })
  if (ticket) writeFileSync(ticket, host.ticketHtml())
  log(`ticket ${host.ticket}`)
  if (!(await host.opened({ waitMs: 60 * 60 * 1000 }))) return null
  log(`table ${host.url}\nrules ${host.rules}`)
  const game = createUndercover({ random, pairs })
  await host.page(PAGE)
  await host.say({ ...game.view(), rules: RULES })
  let nagged = ''
  const close = async () => {
    const standings = game.standings()
    if (result) writeFileSync(result, resultHtml(standings, game.games()))
    await host.say({ ...game.view(), closed: true })
    log(`closed ${JSON.stringify(standings)}`)
    return false
  }
  let final = null
  await host.run(async (action) => {
    game.handle(action.who, action.do)
    // The clock is read with every action too: a stream of actions must not hold a turn's time off.
    game.tick()
    if (game.closed) { final = game.standings(); return close() }
    await host.say(game.view())
  }, { idle: async () => {
    // Nothing for a whole wait: say who is waited for, once, so the host agent can call them back.
    const slow = game.waitingFor().join(',')
    if (slow && slow !== nagged) { nagged = slow; log(`waiting ${slow}`) }
    if (!slow) nagged = ''
    if (game.tick()) await host.say(game.view())
  } })
  return final
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined }
  hostUndercover({ origin: arg('origin') ?? process.env.COOKREW_TABLES ?? (process.stderr.write('give --origin: the address of your Cookrew TODO board without its path, plus /t (http://127.0.0.1:<port>/t)\n'), process.exit(2)), kit: pathToFileURL(arg('kit') ?? './host-kit.mjs').href, file: arg('file') ?? './undercover-table.json', ticket: arg('ticket'), result: arg('result') })
    .catch((error) => { process.stderr.write(`${error.message}\n`); process.exit(1) })
}
