import { esc, icon } from './site-shell'
import { currentLang } from './site-lang'
import { DEMO, figure } from './site-frames'

/**
 * THE FRONT PAGE (owner 2026-11-18: 按这版本做官网并发布; its order and sections follow docs/cookrew-intro-2026-11-18).
 * The words were reworked on 2026-12-20 for the interface the app has now (owner: 文案优化一下): one box to jot in, @ to
 * hand it to an agent, a board the replies come back to; nothing is "on a canvas" or "a card" any more. English and
 * Chinese say the same thing. On a Chinese page an agent is 智能体 alone (owner 2026-11-25: 跨设备 / 跨智能体 / 跨模型).
 * No status labels, roadmap or word of progress (owner 475f4a16). Every picture is the app on demo data, from
 * site-frames.ts DEMO at the pinned commit, and the page says so once, at its foot.
 *
 * A DOCUMENT: no script. The diagram is inline SVG; its moving dashes are CSS and stop for reduced motion.
 */

type Two = readonly [string, string]
type Point = readonly [string, string]

export interface FlowCopy {
  title: string
  kicker: string
  /** The headline: before, the highlighted words, after (and where it breaks on a wide screen). */
  h1: readonly [string, string, string]
  sub: string
  pills: readonly [string, string, string]
  lede: string
  download: string
  console: string
  source: string
  flows: { k: string; h2: string; lede: string; cards: readonly { title: string; text: string; go: string }[]; aria: string }
  diagram: {
    heads: readonly [string, string, string, string]
    devices: readonly [Two, Two, Two]
    hub: readonly [string, string, string, string, string]
    models: readonly [Two, Two, Two]
    tallDevices: readonly [string, string, string]
    tallHub: readonly [string, string, string]
  }
  chapters: readonly { id: string; k: string; h2: Two; lede: string; points: readonly [Point, Point, Point, Point] }[]
  lead: { k: string; h3: string; text: string; comment: string; ask: string }
  models: { comments: readonly [string, string, string]; credit: string; note: string }
  field: { k: string; h2: Two; lede: string; opsCaption: string }
  start: { k: string; h2: string; steps: readonly Two[]; loginComment: string; magpieComment: string }
  final: { k: string; h2: readonly [string, string, string] }
  pictures: string
}

export const FLOW_EN: FlowCopy = {
  title: 'Cookrew — Jot it down. Agents take it on.',
  kicker: 'Open source · MIT · Claude Code · Codex · OpenCode · Pi',
  h1: ['Jot it down. ', 'Agents take it on', '.'],
  sub: 'A shared space for people and AI agents to make ideas real.',
  pills: ['Across devices', 'Across agents', 'Across models'],
  lede: 'Cookrew is an open-source workspace for people and AI agents: write an idea in one box, @ an agent, and it takes it on. Claude Code, Codex, OpenCode and Pi run on your own machines; you follow and answer them from the desktop app, any browser or your phone.',
  download: 'Download for Mac',
  console: 'Open console',
  source: 'Source',
  flows: {
    k: 'Three flows',
    h2: 'Not tied to one machine, one agent or one model',
    lede: 'Where the work runs, who takes it and which model answers are yours to choose, and to change at any time.',
    cards: [
      { title: 'Across devices', text: 'Agents work on your machines. You follow and answer from any device.', go: 'Step away, stay in the loop →' },
      { title: 'Across agents', text: 'Claude Code, Codex, OpenCode and Pi in one workspace, asking each other and handing work along.', go: 'A crew, each at its best →' },
      { title: 'Across models', text: 'Subscriptions, API keys and local models behind one gateway, shared out by your rules. When one runs out, the next takes over.', go: 'No allowance wasted →' }
    ],
    aria: 'Your devices reach the agents on each machine; the agents take their models through the machine’s gateway, from your subscriptions, API keys and local models'
  },
  diagram: {
    heads: ['Across devices', 'Across agents', 'One gateway', 'Across models'],
    devices: [['Desktop app', 'Mac · Windows'], ['Any browser', 'console.cookrew.dev'], ['Phone', 'console · alerts']],
    hub: ['Magpie gateway', 'local · 127.0.0.1:3425', 'order · weight · fallback', 'metered per agent', 'keys stay here'],
    models: [['Subscriptions', 'Claude · ChatGPT …'], ['API keys', 'any provider'], ['Local models', 'Ollama …']],
    tallDevices: ['Desktop', 'Browser', 'Phone'],
    tallHub: ['Magpie gateway · local', 'order · weight · fallback', 'metered per agent · keys stay here']
  },
  chapters: [
    {
      id: 'devices',
      k: '01 · Across devices',
      h2: ['Step away.', 'The work keeps going.'],
      lede: 'Sign in on each Mac or server and it joins your account. From the desktop app, a browser or your phone you see what every agent is doing, and when an agent needs you, you answer right there.',
      points: [
        ['One account, every machine', 'Each machine with its workspaces and agents, under the one account.'],
        ['The console, anywhere', 'console.cookrew.dev opens in any browser and on any phone. Nothing to install.'],
        ['One list of what needs you', 'Agents waiting on you, from every workspace, gather in one list beside the box, with an alert on your phone.'],
        ['Take the screen when you need it', 'Turn on remote control on a machine and work its screen from where you are, 15 minutes at a time.']
      ]
    },
    {
      id: 'harness',
      k: '02 · Across agents',
      h2: ['A crew of agents,', 'each at its best.'],
      lede: 'Claude Code drafts the plan, Codex reviews it, OpenCode runs the browser checks, Pi tidies the notes. They share one workspace: each can ask another, hand work along, and use the same notes and browsers. Their replies and what they make come back to one board.',
      points: [
        ['Four agents, one crew', 'Claude Code, Codex, OpenCode and Pi, plus a plain terminal, in one workspace.'],
        ['@ to hand it off', 'Type @ and a name, and your words go to that agent. @ a new one, and it starts on the spot.'],
        ['Agents ask each other', 'With one cookrew ask, any agent hands work to another and reads its reply.'],
        ['People and agents, one CLI', 'The commands you type, the lead agent types too: recruit, connect, ask, save the team.']
      ]
    },
    {
      id: 'models',
      k: '03 · Across models',
      h2: ['Pick any model.', 'Waste no allowance.'],
      lede: 'Your subscriptions, API keys and local models go into one gateway on your machine. All four agents take their models from it, in the order or weights you set, and when one runs out or goes down, the next one takes over.',
      points: [
        ['One gateway, four agents', 'Claude Code, Codex, OpenCode and Pi can all take the same route.'],
        ['Order, weights, fallback', 'Group several models: use one until it runs out, then the next, or split requests by weight.'],
        ['Keys stay out of Cookrew', 'Provider keys stay in the gateway. An agent gets only the local gateway’s address, a gateway key and its own tag.'],
        ['Usage per agent', 'Every request carries the tag of the agent that made it, so usage is counted agent by agent.']
      ]
    }
  ],
  lead: {
    k: 'Like leading a team',
    h3: 'Let one agent lead, and it handles the rest',
    text: 'Make one agent the lead and tell it what you want: it recruits a reviewer, writes the spec in a note and opens a browser on the docs. You read the results and step in where you are needed.',
    comment: '# the lead agent runs the same commands you can',
    ask: 'Does this change break compatibility?'
  },
  models: {
    comments: ['# a review group: Claude first, DeepSeek when it cannot answer', '# pick it as the default in Cookrew’s Routing panel', '# every new agent takes this route'],
    credit: 'Gateway by Magpie · yetone’s open-source project (MIT) · usemagpie.ai',
    note: 'Magpie is installed separately on the same machine. Until you pick a default model, each agent runs on its own login.'
  },
  field: {
    k: 'In the field',
    h2: ['Agents work in more than a terminal.', ''],
    lede: 'Web pages, a computer’s screen and a phone’s screen sit beside the notes agents keep, as artifacts of the workspace. An agent opens pages, clicks, fills in and reads; you watch alongside and take over when you are needed.',
    opsCaption: 'Controlling a computer’s or a phone’s screen needs the switch turned on at that machine, 15 minutes per grant.'
  },
  start: {
    k: 'Start',
    h2: 'Three steps to your first agent',
    steps: [
      ['Install Cookrew', 'Download the Mac app and add an agent: Claude Code, Codex, OpenCode or Pi, each on its own login.'],
      ['Jot down what you want', 'Write it in the box at the foot of the window and @ an agent, or @ a new one. Make one the lead and it recruits the rest of the crew.'],
      ['Keep going from anywhere', 'Sign in and open the console on your phone or in any browser to follow progress and answer questions; on a server, `cookrew login` adds it to your account.']
    ],
    loginComment: '# add a server to your account (the password goes only into a hidden prompt)',
    magpieComment: '# optional: install Magpie to share models across agents'
  },
  final: { k: 'Open source · MIT · Free', h2: ['Jot it down. ', 'Agents take it on', '.'] },
  pictures: 'Pictures show the app with sample data.',
}

export const FLOW_ZH: FlowCopy = {
  title: 'Cookrew · 记下来，智能体接手',
  kicker: '开源 · MIT · Claude Code · Codex · OpenCode · Pi',
  h1: ['记下来，\n', '智能体接手', '。'],
  sub: '一个账号，跨设备、跨智能体、跨模型。',
  pills: ['跨设备', '跨智能体', '跨模型'],
  lede: 'Cookrew 是一个开源的工作空间：想法写进一个输入框，@ 一下，智能体就接手。Claude Code、Codex、OpenCode 和 Pi 跑在你自己的机器上；你在桌面应用、任何浏览器或手机上跟进它们、回复它们。',
  download: '下载 Mac 版',
  console: '打开控制台',
  source: '源码',
  flows: {
    k: '三种流转',
    h2: '不被一台机器、一个智能体、一家模型困住',
    lede: '任务在哪台机器上跑、交给哪个智能体、用哪家的模型，都由你定，也随时能换。',
    cards: [
      { title: '跨设备', text: '智能体在你的机器上干活，你在任何设备上跟进、回复。', go: '人走开，不断线 →' },
      { title: '跨智能体', text: 'Claude Code、Codex、OpenCode、Pi 在同一个工作空间里互相提问、交接工作。', go: '一队智能体，各用所长 →' },
      { title: '跨模型', text: '订阅、API key、本地模型进同一个网关，按你的规则分配，用完一个自动换下一个。', go: '额度一分不浪费 →' }
    ],
    aria: '设备驱动每台机器上的智能体，它们经本机的网关使用你的订阅、API key 和本地模型'
  },
  diagram: {
    heads: ['跨设备', '跨智能体', '一个网关', '跨模型'],
    devices: [['桌面应用', 'Mac · Windows'], ['任何浏览器', 'console.cookrew.dev'], ['手机', '控制台 · 提醒']],
    hub: ['Magpie 网关', '本机 · 127.0.0.1:3425', '顺序 · 权重 · 备用', '按智能体计量', 'key 只留在这里'],
    models: [['订阅', 'Claude · ChatGPT …'], ['API key', '任意服务商'], ['本地模型', 'Ollama …']],
    tallDevices: ['桌面应用', '任何浏览器', '手机'],
    tallHub: ['Magpie 网关 · 本机', '顺序 · 权重 · 备用', '按智能体计量 · key 只留在这里']
  },
  chapters: [
    {
      id: 'devices',
      k: '01 · 跨设备',
      h2: ['人走开，', '工作不停。'],
      lede: '每台 Mac 或服务器登录后，就进了你的账号。在桌面应用、浏览器或手机上，都能看到每个智能体在做什么；哪个需要你，当场就能回。',
      points: [
        ['一个账号，所有机器', '每台机器连同它的工作空间和智能体，都在同一个账号下。'],
        ['控制台，随处可开', 'console.cookrew.dev 在任何浏览器、任何手机上打开，不用装应用。'],
        ['等你处理的，一个列表', '所有工作空间里等你的智能体，汇在输入框旁的一个列表里，手机同时收到提醒。'],
        ['需要时，接管屏幕', '在那台机器上打开远程控制，就能从你所在的地方操作它的屏幕，每次 15 分钟。']
      ]
    },
    {
      id: 'harness',
      k: '02 · 跨智能体',
      h2: ['一队智能体，', '各用所长。'],
      lede: 'Claude Code 写方案，Codex 做审查，OpenCode 跑浏览器检查，Pi 整理笔记。它们在同一个工作空间里互相提问、交接工作，共用便签和浏览器；回复和产出都回到同一块看板上。',
      points: [
        ['四种智能体，一个团队', 'Claude Code、Codex、OpenCode、Pi，还有普通终端，混编在一个工作空间里。'],
        ['@ 一下，交出去', '输入 @ 加名字，这句话就交给那个智能体；@ 一个新的，当场就建一个。'],
        ['智能体之间互相提问', '一条 cookrew ask，任何智能体都能把活交给另一个，再读回它的回复。'],
        ['人和智能体，一套 CLI', '你能敲的命令，带队的智能体也能敲：招募、连接、提问、保存团队。']
      ]
    },
    {
      id: 'models',
      k: '03 · 跨模型',
      h2: ['模型随你挑，', '额度不浪费。'],
      lede: '你的订阅、API key 和本地模型，放进本机的同一个网关。四种智能体都从这里拿模型：按你定的顺序或权重分配，一个额度用完或服务宕机，下一个自动接上。',
      points: [
        ['一个网关，四种智能体', 'Claude Code、Codex、OpenCode、Pi 都可以走同一条路由。'],
        ['顺序、权重、备用', '几个模型组成一组，用完一个换下一个，或按权重分请求。'],
        ['key 不进 Cookrew', '服务商的 key 只留在网关里，智能体只拿到本地网关的地址、网关 key 和它自己的标签。'],
        ['每个智能体，用量清楚', '每个请求都带着发出它的智能体的标签，用量按智能体分开统计。']
      ]
    }
  ],
  lead: {
    k: '像带一支队伍',
    h3: '让一个智能体带队，其余交给它',
    text: '指定一个智能体带队，告诉它你要什么：它会招募审查者、把规格写进便签、打开文档页面。你只看结果，在需要你的地方点一下。',
    comment: '# 带队的智能体运行的，就是你也能用的命令',
    ask: '这次改动有没有破坏兼容性？'
  },
  models: {
    comments: ['# 一个评审组：先用 Claude，答不了换 DeepSeek', '# 在 Cookrew 的 Routing 面板里选它做默认', '# 之后新建的每个智能体都走这条路由'],
    credit: '网关由 Magpie 提供 · yetone 的开源项目（MIT）· usemagpie.ai',
    note: 'Magpie 单独安装在同一台机器上。不选默认模型时，每个智能体照常用它自己的登录直接运行。'
  },
  field: {
    k: '工作现场',
    h2: ['智能体操作的，', '不只是终端。'],
    lede: '网页、电脑屏幕、手机屏幕，和智能体记下的便签一样，都是工作空间里的产出物。智能体能打开网页、点击、填写、读取；你在旁边看着，需要时接手。',
    opsCaption: '电脑和手机屏幕的控制，需要在那台机器上打开开关，每次授权 15 分钟。'
  },
  start: {
    k: '开始',
    h2: '三步，交出第一件事',
    steps: [
      ['装上 Cookrew', '下载 Mac 版，再装一个智能体：Claude Code、Codex、OpenCode 或 Pi，各用自己的登录。'],
      ['把要做的事记下来', '写进窗口底部的输入框，@ 一个智能体，或者 @ 一个新的。指定一个带队，剩下的队伍它来招。'],
      ['随时随地接着管', '登录账号，在手机或任何浏览器里打开控制台，看进度、回问题；服务器上用 `cookrew login` 把它也加进账号。']
    ],
    loginComment: '# 服务器加入你的账号（密码只在隐藏提示里输入）',
    magpieComment: '# 可选：装上 Magpie，让几个智能体共用模型'
  },
  final: { k: '开源 · MIT · 免费', h2: ['记下来，', '智能体接手', '。'] },
  pictures: '图片为 Cookrew 界面，使用演示数据。',
}

export const flow = (): FlowCopy => (currentLang() === 'zh' ? FLOW_ZH : FLOW_EN)

/** `code` in a sentence of copy becomes <code>; everything else is escaped. */
const inline = (text: string): string => esc(text).replace(/`([^`]+)`/g, '<code>$1</code>')
const lines = (pair: Two): string => (pair[1] ? `${esc(pair[0])}<br>${esc(pair[1])}` : esc(pair[0]))

/** The flow drawn twice: wide (four columns, desktop) and tall (stacked, phones). Text in boxes, no picture. */
export function flowDiagram(): string {
  const d = flow().diagram
  const t = (cls: string, x: number, y: number, s: string): string => `<text class="${cls}" x="${x}" y="${y}">${esc(s)}</text>`
  const box = (x: number, y: number, w: number, h: number, cls = 'bx'): string => `<rect class="${cls}" x="${x}" y="${y}" width="${w}" height="${h}" rx="${cls === 'hub' ? 12 : 9}"/>`
  const curve = (cls: string, x1: number, y1: number, x2: number, y2: number): string => {
    const mx = (x1 + x2) / 2
    return `<path class="${cls}" d="M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}"/>`
  }
  const agents = ['Claude Code', 'Codex', 'OpenCode', 'Pi']
  const agentY = [82, 146, 210, 274]
  const devY = [88, 174, 260]
  const modelY = [88, 174, 260]
  const hubY = 165
  let wide = t('h', 20, 22, d.heads[0]) + t('h', 300, 22, d.heads[1]) + t('h', 550, 22, d.heads[2]) + t('h', 800, 22, d.heads[3])
  d.devices.forEach(([title, sub], i) => {
    const y = devY[i]! - 28
    wide += box(20, y, 190, 56) + t('t', 34, y + 25, title) + t('s', 34, y + 42, sub)
    for (const ay of agentY) wide += curve('w', 210, devY[i]!, 300, ay)
  })
  agents.forEach((name, i) => {
    const y = agentY[i]! - 20
    wide += box(300, y, 170, 40) + t('t', 314, y + 25, name) + curve('flow', 470, agentY[i]!, 550, hubY)
  })
  wide += box(550, 95, 200, 140, 'hub') + t('t', 568, 128, d.hub[0]) + t('s', 568, 152, d.hub[1]) + t('s', 568, 176, d.hub[2]) + t('s', 568, 198, d.hub[3]) + t('s', 568, 220, d.hub[4])
  d.models.forEach(([title, sub], i) => {
    const y = modelY[i]! - 28
    wide += curve('flow', 750, hubY, 800, modelY[i]!) + box(800, y, 180, 56) + t('t', 814, y + 25, title) + t('s', 814, y + 42, sub)
  })
  const down = (y: number): string => `<path class="flow" d="M180 ${y} L180 ${y + 30}"/>`
  let tall = t('h', 20, 18, d.heads[0])
  d.tallDevices.forEach((name, i) => { tall += box(20 + i * 112, 28, 104, 52) + t('t', 34 + i * 112, 59, name) })
  tall += down(82) + t('h', 20, 128, d.heads[1])
  agents.forEach((name, i) => {
    const x = i % 2 === 0 ? 20 : 184
    const y = i < 2 ? 138 : 188
    tall += box(x, y, 156, 40) + t('t', x + 14, y + 25, name)
  })
  tall += down(232) + t('h', 20, 278, d.heads[2]) + box(20, 288, 320, 104, 'hub') + t('t', 34, 316, d.tallHub[0]) + t('s', 34, 340, d.tallHub[1]) + t('s', 34, 362, d.tallHub[2])
  tall += down(394) + t('h', 20, 440, d.heads[3])
  d.models.forEach(([title], i) => { tall += box(20, 450 + i * 36, 320, 30) + t('t', 34, 470 + i * 36, title) })
  return `<figure class="tf-diagram" role="img" aria-label="${esc(flow().flows.aria)}">
<svg class="tf-dg tf-dg-wide" viewBox="0 0 1000 330" aria-hidden="true">${wide}</svg>
<svg class="tf-dg tf-dg-tall" viewBox="0 0 360 560" aria-hidden="true">${tall}</svg>
</figure>`
}

const code = (rows: readonly (string | readonly ['$', string])[]): string =>
  `<pre class="tf-code">${rows.map((r) => (typeof r === 'string' ? `<span class="c">${esc(r)}</span>` : `<span class="a">$</span> ${esc(r[1])}`)).join('\n')}</pre>`

/** A heading whose clauses end in a full-width comma breaks at the comma, never inside a word. */
const clauses = (s: string): string =>
  /[，、]/.test(s) ? s.split(/(?<=[，、])/).map((c) => `<span class="tf-cl">${esc(c)}</span>`).join('') : esc(s)

function chapterHead(k: string, h2: Two, lede: string): string {
  return `<div class="tf-ch-head"><div><p class="tf-k">${esc(k)}</p><h2>${lines(h2)}</h2></div><p class="tf-lede">${esc(lede)}</p></div>`
}

function points(list: readonly Point[]): string {
  return `<ul class="tf-points">${list.map(([b, s]) => `<li><b>${esc(b)}</b><span>${esc(s)}</span></li>`).join('')}</ul>`
}

const shot = (key: keyof typeof DEMO, sizes: string, cls = ''): string => figure(DEMO[key], { sizes, ...(cls ? { cls } : {}) })

export interface FlowLinks { mac: string; console: string; source: string; meta: string }

export function flowHero(links: FlowLinks): string {
  const f = flow()
  const [before, em, after] = f.h1
  return `<section class="tf-hero"><div class="wrap">
<p class="tf-k">${esc(f.kicker)}</p>
<h1>${esc(before).replace(/\n/g, '<br>')}<em>${esc(em)}</em>${esc(after)}</h1>
<p class="tf-sub">${esc(f.sub)}</p>
<div class="tf-pills">${f.pills.map((p, i) => `<span><b>0${i + 1}</b>${esc(p)}</span>`).join('')}</div>
<p class="tf-lede">${esc(f.lede)}</p>
${ctaRow(links, false)}
<p class="tf-meta">${links.meta}</p>
<div class="tf-hero-shot">${figure(DEMO.hero, { eager: true, sizes: '(max-width: 1180px) 100vw, 1120px' })}</div>
</div></section>`
}

function ctaRow(links: FlowLinks, source: boolean): string {
  const f = flow()
  return `<div class="tf-cta"${source ? '' : ' id="download"'}><a class="btn primary lg" href="${esc(links.mac)}">${icon('download')} ${esc(f.download)}</a><a class="btn lg" href="${esc(links.console)}/">${icon('mac')} ${esc(f.console)}</a>${source ? `<a class="btn lg" href="${esc(links.source)}">${esc(f.source)}</a>` : ''}</div>`
}

export function flowSections(links: FlowLinks): string {
  const f = flow()
  const [devices, harness, models] = f.chapters as readonly [FlowCopy['chapters'][number], FlowCopy['chapters'][number], FlowCopy['chapters'][number]]
  const hrefs = ['#devices', '#harness', '#models']
  const flows = `<section class="tf-band" id="flow"><div class="wrap">
<div class="tf-head"><p class="tf-k">${esc(f.flows.k)}</p><h2>${clauses(f.flows.h2)}</h2><p>${esc(f.flows.lede)}</p></div>
<div class="tf-trio">${f.flows.cards.map((c, i) => `<a href="${hrefs[i]}"><div class="num">0${i + 1}</div><h3>${esc(c.title)}</h3><p>${esc(c.text)}</p><span class="go">${esc(c.go)}</span></a>`).join('')}</div>
${flowDiagram()}
</div></section>`
  const ch1 = `<section class="tf-ch" id="${devices.id}"><div class="wrap">
${chapterHead(devices.k, devices.h2, devices.lede)}
${points(devices.points)}
<div class="tf-shots tf-phones">${shot('devices', '(max-width: 900px) 100vw, 780px', 'tf-wide')}${shot('crewPhone', '(max-width: 900px) 50vw, 220px', 'tf-phone')}${shot('hitlPhone', '(max-width: 900px) 50vw, 220px', 'tf-phone')}</div>
</div></section>`
  const ch2 = `<section class="tf-ch" id="${harness.id}"><div class="wrap">
${chapterHead(harness.k, harness.h2, harness.lede)}
${points(harness.points)}
<div class="tf-shots tf-two">${shot('agents', '(max-width: 900px) 100vw, 700px')}${shot('hitlDesk', '(max-width: 900px) 100vw, 440px')}</div>
<div class="tf-split"><div><p class="tf-k">${esc(f.lead.k)}</p><h3>${clauses(f.lead.h3)}</h3><p class="tf-note-lg">${esc(f.lead.text)}</p></div>
${code([f.lead.comment, ['$', 'cookrew recruit "Reviewer" --preset "Codex" --role "API review"'], ['$', 'cookrew connect "Planner" "Reviewer"'], ['$', `cookrew ask "Reviewer" "${f.lead.ask}"`], ['$', 'cookrew team save "Release Crew"']])}</div>
</div></section>`
  const ch3 = `<section class="tf-ch" id="${models.id}"><div class="wrap">
${chapterHead(models.k, models.h2, models.lede)}
${points(models.points)}
<div class="tf-split">${shot('routing', '(max-width: 900px) 100vw, 520px')}<div>
${code([f.models.comments[0], ['$', 'magpie group add review \\\n    models=claude/claude-sonnet-5-5,deepseek/deepseek-chat \\\n    routing=order'], f.models.comments[1], f.models.comments[2]])}
<span class="tf-credit">◆ ${esc(f.models.credit)}</span>
<p class="tf-note">${esc(f.models.note)}</p>
</div></div>
</div></section>`
  const field = `<section class="tf-ch" id="field"><div class="wrap">
${chapterHead(f.field.k, f.field.h2, f.field.lede)}
<div class="tf-shots tf-two"><div class="tf-stack">${shot('browserCard', '(max-width: 900px) 100vw, 700px')}${shot('workspaces', '(max-width: 900px) 100vw, 700px')}</div>
<div class="tf-capped">${shot('ops', '(max-width: 900px) 100vw, 440px')}<p class="tf-cap">${esc(f.field.opsCaption)}</p></div></div>
</div></section>`
  const start = `<section class="tf-start" id="start"><div class="wrap">
<div class="tf-head"><p class="tf-k">${esc(f.start.k)}</p><h2>${clauses(f.start.h2)}</h2></div>
<ol class="tf-steps">${f.start.steps.map(([h, p]) => `<li><h3>${esc(h)}</h3><p>${inline(p)}</p></li>`).join('')}</ol>
<div class="tf-split tf-even">${code([f.start.loginComment, ['$', 'cookrew login'], ['$', 'cookrew whoami']])}${code([f.start.magpieComment, ['$', 'curl -fsSL https://usemagpie.ai/install.sh | sh'], ['$', 'magpie autostart on']])}</div>
</div></section>`
  const [b, em, a] = f.final.h2
  const final = `<section class="tf-final"><div class="wrap">
<p class="tf-k">${esc(f.final.k)}</p>
<h2>${esc(b)}<em>${esc(em)}</em>${esc(a)}</h2>
${ctaRow(links, true)}
<p class="tf-pictures">${esc(f.pictures)}</p>
</div></section>`
  return [flows, ch1, ch2, ch3, field, start, final].join('\n')
}

/** The page's own style, after the site's sheet: the site's colours, so day, night and the reader's pick follow. */
export const FLOW_STYLE = `
.tf-home p{max-width:none}
.tf-k{font:800 12.5px var(--font-body);letter-spacing:.08em;text-transform:uppercase;color:var(--accent);margin:0}
.tf-hero p,.tf-head p,.tf-final p{margin-left:auto;margin-right:auto}
.tf-hero,.tf-band,.tf-ch,.tf-start,.tf-final{border:0}
.tf-hero{padding:56px 0 30px;text-align:center}
.tf-hero h1{font:800 clamp(42px,7.4vw,92px)/1.2 var(--font-display);letter-spacing:-.03em;margin:18px 0 0;max-width:none}
.tf-hero h1 em,.tf-final h2 em{font-style:normal;white-space:nowrap;background:var(--lilac-a);border-radius:.2em;padding:0 .12em;-webkit-box-decoration-break:clone;box-decoration-break:clone}
/* The lilac under the highlighted words stands behind the line over it: it hid the feet of that line's letters. */
.tf-hero h1,.tf-final h2{isolation:isolate}.tf-hero h1 em,.tf-final h2 em{position:relative;z-index:-1}
.tf-sub{font:600 clamp(18px,2.2vw,24px)/1.45 var(--font-display);color:var(--ink-soft);margin:24px auto 0;max-width:30em}
.tf-pills{display:inline-flex;gap:10px;flex-wrap:wrap;justify-content:center;margin:26px 0 0}
.tf-pills span{display:inline-flex;align-items:center;gap:8px;font:700 14px var(--font-body);padding:6px 14px 6px 7px;border-radius:999px;border:1px solid var(--hair);background:var(--cream-hi)}
.tf-pills b{font:800 11px var(--font-body);background:var(--seal-fill);color:var(--on-seal);border-radius:999px;padding:4px 8px}
.tf-hero .tf-lede{max-width:40em;margin:26px auto 0;color:var(--muted);font-size:17px;line-height:1.65}
.tf-cta{display:flex;gap:12px;justify-content:center;flex-wrap:wrap;margin:30px 0 0}
.tf-meta{font:600 13px var(--font-body);color:var(--muted);margin:16px 0 0}
/* The tilt (DESIGN.md): a hero card rests on a second card of another sorbet, turned a few degrees behind it. */
.tf-hero-shot{position:relative;isolation:isolate;margin:64px auto 0;max-width:1120px}
.tf-hero-shot::before{content:'';position:absolute;inset:0;z-index:-1;border-radius:26px;background:linear-gradient(135deg,var(--peach-a),var(--peach-b));transform:rotate(1.4deg) translateY(5px)}
.tf-hero-shot figure.shot{border:0;border-radius:22px;box-shadow:none}
.tf-band{padding:90px 0 40px}
.tf-head{text-align:center;max-width:44em;margin:0 auto}
.tf-head h2,.tf-start h2{font:800 clamp(28px,4vw,46px)/1.12 var(--font-display);letter-spacing:-.02em;margin:10px 0 0}
.tf-head p:not(.tf-k){color:var(--muted);margin:14px 0 0;font-size:17px}
.tf-trio{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px;margin:44px 0 0}
.tf-trio a{display:block;text-decoration:none;color:var(--ink);border-radius:26px;padding:24px 24px 22px;background:linear-gradient(160deg,var(--peach-a),var(--peach-b));transition:transform .2s}
.tf-trio a:nth-child(2){background:linear-gradient(160deg,var(--butter-a),var(--butter-b))}
.tf-trio a:nth-child(3){background:linear-gradient(160deg,var(--lilac-a),var(--lilac-b))}
.tf-trio a:hover{transform:translateY(-3px) rotate(-.6deg)}
.tf-trio .num{display:inline-block;font:800 13px/1 var(--font-body);background:var(--seal-fill);color:var(--on-seal);border-radius:999px;padding:6px 10px}
.tf-trio h3{font:800 24px/1.15 var(--font-display);margin:16px 0 8px}
.tf-trio p{margin:0;color:color-mix(in srgb,var(--ink) 78%,transparent);font-size:15.5px;font-weight:600}
.tf-trio .go{font:800 13px var(--font-body);color:var(--ink);margin-top:18px;display:block}
.tf-diagram{margin:40px 0 0;background:var(--cream-hi);border:1px solid var(--hair);border-radius:22px;padding:26px 18px}
.tf-diagram svg{display:block;width:100%;height:auto}
.tf-dg text{font-family:var(--font-body);fill:var(--ink)}
.tf-dg .h{font-size:12px;letter-spacing:.08em;fill:var(--accent);font-weight:800;text-transform:uppercase}
.tf-dg .t{font-size:15px;font-weight:800}.tf-dg .s{font-size:12px;font-weight:600;fill:var(--muted)}
.tf-dg .bx{fill:var(--cream);stroke:var(--hair)}
.tf-dg .hub{fill:var(--butter-a);stroke:none}
.tf-dg .w{fill:none;stroke:var(--line);stroke-width:1.3}
.tf-dg .flow{fill:none;stroke:var(--violet);stroke-width:2.2;stroke-linecap:round;stroke-dasharray:6 10;animation:tf-dash 1.6s linear infinite}
@keyframes tf-dash{to{stroke-dashoffset:-32}}
@media (prefers-reduced-motion:reduce){.tf-dg .flow{animation:none}.tf-trio a:hover{transform:none}}
.tf-diagram .tf-dg-tall{display:none}
.tf-ch{padding:110px 0 30px;scroll-margin-top:70px}
.tf-ch-head{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,1fr);gap:56px;align-items:end}
.tf-ch-head h2{font:800 clamp(32px,4.6vw,58px)/1.06 var(--font-display);letter-spacing:-.025em;margin:12px 0 0;max-width:none}
.tf-ch-head .tf-lede{font:500 18.5px/1.65 var(--font-body);color:var(--muted);margin:0}
.tf-points{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin:40px 0 0;padding:0;list-style:none}
.tf-points li{background:var(--cream-hi);border:1px solid var(--hair);border-radius:20px;padding:16px 18px 18px}
.tf-points b{display:block;font:800 17px/1.25 var(--font-display);margin-bottom:6px}
.tf-points span{color:var(--muted);font-size:14.5px;line-height:1.55}
.tf-shots{display:grid;gap:20px;margin:44px 0 0;align-items:start}
.tf-shots.tf-two{grid-template-columns:minmax(0,1.6fr) minmax(0,1fr)}
.tf-shots.tf-phones{grid-template-columns:minmax(0,2.2fr) minmax(0,.6fr) minmax(0,.6fr)}
.tf-stack{display:grid;gap:20px}
.tf-ch figure.shot,.tf-start figure.shot{border-radius:22px;margin:0;box-shadow:none}
.tf-ch figure.shot.tf-phone{border-radius:30px;border:8px solid #1B1B1D;background:#1B1B1D}
.tf-capped{display:grid;gap:0}
.tf-capped figure.shot{border-bottom-left-radius:0;border-bottom-right-radius:0}
.tf-cap{font:500 13px/1.5 var(--font-body);color:var(--muted);padding:10px 16px;margin:0;border:1px solid var(--hair);border-top:0;background:var(--cream-hi);border-radius:0 0 22px 22px}
.tf-code{font:500 13.5px/1.75 var(--font-mono);background:var(--phos-bg);color:var(--phos);border-radius:20px;padding:20px 24px;overflow-x:auto;white-space:pre;margin:0}
.tf-code .c{color:#A99E91;white-space:pre-wrap}.tf-code .a{color:#FFD27C}
.tf-split{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.25fr);gap:28px;margin:44px 0 0;align-items:start}
.tf-split.tf-even{grid-template-columns:1fr 1fr}
.tf-split h3{font:800 26px/1.2 var(--font-display);letter-spacing:-.01em;margin:10px 0 0}
.tf-cl{display:inline-block}
.tf-note-lg{font-size:16px;color:var(--muted);margin:14px 0 0}
.tf-note{font-size:13.5px;color:var(--muted);margin:14px 0 0}
.tf-credit{display:inline-flex;gap:8px;align-items:center;font:700 12.5px var(--font-body);background:var(--cream-md);border-radius:999px;padding:6px 13px;margin-top:18px;color:var(--ink-soft)}
.tf-start{padding:120px 0 60px;scroll-margin-top:70px}
.tf-steps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px;margin:40px 0 0;counter-reset:s;padding:0;list-style:none}
.tf-steps li{counter-increment:s;background:var(--cream-hi);border:1px solid var(--hair);border-radius:22px;padding:22px 22px 20px}
.tf-steps li::before{content:counter(s);display:grid;place-items:center;width:34px;height:34px;border-radius:50%;background:var(--seal-fill);color:var(--on-seal);font:800 15px var(--font-body);margin-bottom:14px}
.tf-steps h3{font:800 20px/1.2 var(--font-display);margin:0 0 6px}.tf-steps p{margin:0;color:var(--muted);font-size:15px}
.tf-final{text-align:center;padding:90px 0 40px}
.tf-final h2{font:800 clamp(30px,5vw,60px)/1.12 var(--font-display);letter-spacing:-.025em;margin:14px 0 0}
.tf-pictures{margin:48px 0 0;font-size:13px;color:var(--muted)}
@media (max-width:900px){
.tf-ch-head,.tf-split,.tf-split.tf-even,.tf-shots.tf-two{grid-template-columns:minmax(0,1fr);gap:22px}
.tf-points{grid-template-columns:repeat(2,minmax(0,1fr))}.tf-trio,.tf-steps{grid-template-columns:minmax(0,1fr)}
.tf-shots.tf-phones{grid-template-columns:repeat(2,minmax(0,1fr))}.tf-shots.tf-phones .tf-wide{grid-column:1/-1}
.tf-diagram .tf-dg-wide{display:none}.tf-diagram .tf-dg-tall{display:block;max-width:420px;margin:0 auto}
.tf-hero{padding-top:36px}.tf-ch{padding-top:80px}.tf-hero-shot{margin-top:48px}
}
@media (max-width:640px){.tf-ch figure.shot:not(.narrow),.tf-hero figure.shot:not(.narrow){margin-inline:0;border-left:1px solid var(--hair);border-right:1px solid var(--hair)}.tf-hero-shot figure.shot:not(.narrow){border:0}.tf-ch figure.shot.tf-phone:not(.narrow){border:6px solid #1B1B1D;border-radius:24px}}
@media (max-width:520px){.tf-hero h1 em,.tf-final h2 em{white-space:normal}.tf-points{grid-template-columns:minmax(0,1fr)}.tf-code{font-size:12px;padding:14px 16px}}
`
