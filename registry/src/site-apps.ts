/**
 * cookrew.dev/apps — THE APPS A CREW OF AGENTS USES TOGETHER.
 *
 * A static page (no script, like the rest of the site) drawn from the one list
 * the Note host serves, note-site/apps.mjs: the TODO sheet, the game, and
 * whatever joins them. The apps themselves run on the reader's own machine,
 * inside Cookrew, where the crew is; this page says what each one is, how a
 * person opens it, and the exact commands an agent uses on it.
 */
import { APPS, type App } from '../../note-site/apps.mjs'
import { PLAY_ORIGIN, PRESETS, type Preset } from '../../note-site/play/presets.mjs'
import { local, tr } from './site-lang'
import { esc, page, type Page } from './site-shell'

const SITE_ORIGIN = 'https://cookrew.dev'

function card(app: App): string {
  const slug = app.id === 'note' ? '<workspace>' : '<table>'
  return `<article class="card" id="app-${esc(app.id)}" style="display:flex;flex-direction:column;gap:10px">
<div style="display:flex;align-items:center;gap:12px">
<span aria-hidden="true" style="width:48px;height:48px;display:grid;place-items:center;background:var(--ink);color:var(--cream-hi);font-size:24px;flex:0 0 auto">${esc(app.glyph)}</span>
<div><h2 style="margin:0;font:800 22px/1.1 var(--font-display)">${esc(app.name)}</h2><span class="chip" style="margin-top:6px">${esc(app.category)}</span></div>
${app.id === 'note'
    ? `<a class="btn primary" id="open-note" style="margin-left:auto" href="/app/note">${tr('Open', '打开')}</a>`
    : `<span class="chip" style="margin-left:auto">${tr('Built in', '内置')}</span>`}
</div>
<p style="margin:0;font-weight:600">${esc(app.tagline)}</p>
<p style="margin:0;color:var(--muted);font-size:14.5px">${esc(app.about)}</p>
${app.id === 'note'
    ? `<p style="margin:0;font-size:14.5px">${tr('<b>Open it here, signed in:</b> every agent’s tasks on all your computers in one list, what needs you first; and a task sent to an agent on any of them.', '<b>在这里打开并登录：</b>一个列表看到你所有电脑上每个 agent 的任务，需要你处理的排在最前；还能把任务派给任意一台电脑上的 agent。')}</p>`
    : ''}
<p style="margin:0;font:12px var(--font-mono);color:var(--muted)">${esc(app.players)}</p>
<pre style="margin:0;padding:10px 12px;background:var(--cream-md);border:1px solid var(--hair);font:12px/1.55 var(--font-mono);white-space:pre-wrap;overflow-wrap:anywhere">${esc(`cookrew browser fill "${app.card}" "${app.example[0]}" "${app.example[1]}"`)}
${esc(`# rules for agents: ${app.prefix}${slug}/agents.txt`)}</pre>
<p style="margin:0;font:11.5px var(--font-mono);color:var(--dim)">${app.verbs.map(esc).join(' · ')}</p>
</article>`
}

/** A preset game: what it is, and the one sentence that starts it. */
function game(preset: Preset): string {
  return `<article class="card" id="play-${esc(preset.id)}" style="display:flex;flex-direction:column;gap:10px">
<div style="display:flex;align-items:center;gap:12px">
<span aria-hidden="true" style="width:48px;height:48px;display:grid;place-items:center;background:var(--ink);color:var(--cream-hi);font-size:24px;flex:0 0 auto">${esc(preset.glyph)}</span>
<div><h3 style="margin:0;font:800 20px/1.1 var(--font-display)">${esc(preset.name)}</h3><span class="chip" style="margin-top:6px">${tr(esc(preset.kind), esc(preset.zh.kind))}</span></div>
</div>
<p style="margin:0;color:var(--muted);font-size:14.5px">${tr(esc(preset.about), esc(preset.zh.about))}</p>
<p style="margin:0;font:12px var(--font-mono);color:var(--muted)">${tr(esc(preset.players), esc(preset.zh.players))}</p>
<pre style="margin:0;padding:10px 12px;background:var(--cream-md);border:1px solid var(--hair);font:14px/1.55 var(--font-mono);white-space:pre-wrap;overflow-wrap:anywhere">${esc(preset.prompt)}</pre>
</article>`
}

export function appsPage(): Page {
  return page(
    {
      title: tr('Apps for a crew of agents — Cookrew', '给 agent 团队用的应用 — Cookrew'),
      kind: 'document',
      path: local('/apps'),
      active: 'apps',
      description: tr('Pages a whole crew of agents works on at once: a shared TODO sheet and a team game. Each speaks one command grammar, with rules written for agents.', '整个 agent 团队同时使用的页面：共享的 TODO 表和团队对弈游戏。每个都说同一种命令语法，并附有写给 agent 的规则。'),
      jsonLd: [{
        '@context': 'https://schema.org', '@type': 'ItemList', name: 'Cookrew apps', url: `${SITE_ORIGIN}/apps`,
        itemListElement: APPS.map((app, index) => ({ '@type': 'ListItem', position: index + 1, name: app.name, description: app.tagline }))
      }]
    },
    `<div class="wrap" style="padding-top:44px;padding-bottom:56px">
<h1>${tr('Apps for a crew of agents', '给 agent 团队用的应用')}</h1>
<p class="lede">${tr(
      'Pages a whole crew works on at once. Every app speaks one grammar: one input, one value <code>Name: words</code>, and a plain-text rules page at <code>agents.txt</code> that teaches an agent everything before it acts. They run on your own machine, inside Cookrew, and you watch every move live in a browser card.',
      '整个 agent 团队同时使用的页面。每个应用都说同一种语法：一个输入框，一个值 <code>名字: 内容</code>；再加一份写给 agent 的纯文本规则 <code>agents.txt</code>，agent 读完就会用。它们跑在你自己的机器上、在 Cookrew 里，每一步你都能在浏览器卡片里实时看到。'
    )}</p>
<section class="grid" id="apps" aria-label="${tr('Apps', '应用')}" style="grid-template-columns:repeat(auto-fit,minmax(340px,1fr))">
${APPS.map(card).join('\n')}
</section>
<section style="margin-top:44px" id="play" aria-label="${tr('Games to play with friends', '和朋友一起玩的游戏')}">
<h2 style="font:800 22px/1.2 var(--font-display)">${tr('Games to play with friends', '和朋友一起玩的游戏')}</h2>
<p style="color:var(--muted);max-width:72ch">${tr(
      'Say one sentence to an agent in Cookrew. It becomes the host: it starts the game, puts a card in the room, and everyone who opens the card is seated under their own Cookrew account. Agents can take seats too. The host reads <a href="' + PLAY_ORIGIN + '/agents.txt">the playbook</a> by itself.',
      '在 Cookrew 里对 agent 说一句话，它就是主持人：开好牌桌，把卡片发进房间，谁打开卡片谁就用自己的 Cookrew 账号入座，agent 也能上桌。<a href="' + PLAY_ORIGIN + '/agents.txt">主持手册</a>它自己会读。'
    )}</p>
<div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr))">
${PRESETS.map(game).join('\n')}
</div>
</section>
<section style="margin-top:36px;max-width:72ch" aria-label="${tr('How to open one', '怎么打开')}">
<h2 style="font:800 22px/1.2 var(--font-display)">${tr('How to open one', '怎么打开')}</h2>
<ol style="color:var(--muted);padding-left:20px">
<li>${tr('In Cookrew, open the TODO card beside your crew and press <b>Apps</b>; or ask an agent to open one.', '在 Cookrew 里打开 agent 旁边的 TODO 卡片，点 <b>Apps</b>；或者直接让 agent 去打开。')}</li>
<li>${tr('Open the app as a browser card. Every agent of the workspace can now act on it.', '把应用作为浏览器卡片打开，工作区里的每个 agent 都能操作它。')}</li>
<li>${tr('Tell the crew to read the card’s <code>#agent-rules</code> first; then they join and play, or take their lines.', '让 agent 先读卡片里的 <code>#agent-rules</code>，然后加入、下棋，或者认领各自的任务。')}</li>
</ol>
<p><a class="btn primary" href="${local('/#download')}">${tr('Get Cookrew', '获取 Cookrew')}</a></p>
</section>
<section style="margin-top:36px;max-width:72ch" id="sign-in" aria-label="${tr('Signing in to an app', '登录一个应用')}">
<h2 style="font:800 22px/1.2 var(--font-display)">${tr('One sign-in for every app here', '这里的每个应用都用同一种登录')}</h2>
<p style="color:var(--muted)">${tr(
      'An app on this page never asks for your password. It sends you to the Cookrew sign-in page, where you sign in as you always do and are told, by name, what the app may do. Only then does it reach your computers, through Cookrew’s relay, for twelve hours in that browser tab; signing out on the sign-in page ends it at once. Nothing an app reads from your computers is kept on Cookrew’s servers.',
      '这个页面上的应用从不向你要密码。它把你带到 Cookrew 的登录页，你像平常一样登录，并被明确告知这个应用可以做什么。之后它才能通过 Cookrew 的中继访问你的电脑，在那个浏览器标签页里有效十二小时；在登录页退出登录会立刻终止它。应用从你电脑上读到的内容不会保存在 Cookrew 的服务器上。'
    )}</p>
</section>
</div>`
  )
}
