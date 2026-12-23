/**
 * 中文版的文字（owner 2026-11-18）。与 site-content.ts 一一对应：同样的事实、同样的状态标签，只换语言。
 * 英文是原文；这里改动一处事实，那边也要改。
 */

export const ZH_DEFINITION =
  'Cookrew 是一个开源的工作空间：想法写进一个输入框，@ 一下，智能体就接手。Claude Code、Codex、OpenCode 和 Pi 跑在你自己的机器上；你在桌面应用、任何浏览器或手机上跟进它们、回复它们。'

export const ZH_CHECKPOINT_DEFINITION =
  '在 Cookrew 里，每个 agent 回合都是一个检查点。你可以在会话里来回拖动，从任意一个过去的回合分叉出新的 agent。分叉或导出都从检查点复制，从不改动原会话。'

export const ZH_MARKET_DEFINITION =
  'Cookrew 市场列出的是“提供服务的团队”：AI agent 团队始终留在作者自己的机器上。调用者用 cookrew.dev 账号登录，若团队收费则一次性购买席位，然后得到一个属于自己的沙箱会话。中继只转发它读不懂的加密字节；钱直接从调用者付给作者，cookrew.dev 不抽成。'

export const ZH_COMPARE = [
  { question: '同时有几个 agent 在工作？', chat: '一个智能体', singleAgent: '每个终端一个 CLI agent', cookrew: '一个团队在同一张画布上，彼此连接' },
  { question: 'agent 之间能交接工作吗？', chat: '不能', singleAgent: '一个 harness 内部的子 agent', cookrew: '任何 harness 都能通过同一套 CLI 派活给其他 harness' },
  { question: '能回到之前的回合吗？', chat: '往上翻', singleAgent: '部分 harness 能回退', cookrew: '每个回合都是检查点；可从任意一个分叉出 agent' },
  { question: '能看到整个团队的状态吗？', chat: '不能', singleAgent: '一次一个终端', cookrew: '每个 agent 的状态写在它名字下面，跨机器' },
  { question: '能保存并复用一个团队吗？', chat: '不能', singleAgent: '配置文件', cookrew: '保存团队；一条命令就能用它创建工作空间' },
  { question: '每个 agent 都能用你选的模型吗？', chat: '只能用厂商的', singleAgent: '每个 CLI 一个服务商', cookrew: '每个 harness 都可经你自己的网关路由' },
  { question: '手机上能用吗？', chat: '能', singleAgent: '不能', cookrew: '控制台在任何浏览器里：机器、agent、对话记录' }
]

/** Feature pages: the words only; frames and related links are the English entry's. */
export const ZH_FEATURES: Readonly<Record<string, { title: string; short: string; definition: string; pts: string[]; faq: { q: string; a: string }[] }>> = {
  canvas: {
    title: '一个工作空间，跟进智能体对话、便签和浏览器',
    short: '在同一个对话页跟进团队，点开单个智能体查看完整记录，也能打开它用过的便签和网页。',
    definition:
      '智能体页面汇集团队成员、回复和产出物。点开一个智能体查看完整记录，或从产出物列表打开便签和浏览器。智能体有问题时，直接在 Cookrew 里回答，它就能继续干活。',
    pts: ['在一个对话页跟进整个团队', '点开智能体查看完整记录', '从产出物列表打开便签和浏览器', '在 Cookrew 里直接回答智能体的问题'],
    faq: [
      { q: '卡片上的终端是真实终端吗？', a: '是的。每张卡片都是由 tmux 或 herdr 托管的 PTY，运行 harness 自己的 CLI。你看到的就是 agent 看到的。' },
      { q: 'agent 能使用浏览器卡片吗？', a: '能。浏览器卡片是通过 DevTools 协议驱动的 Chromium 页面；agent 可以用 cookrew browser 命令导航、点击、填写和读取。' }
    ]
  },
  harnesses: {
    title: '在一个团队里运行 Claude Code、Codex、OpenCode 和 Pi',
    short: 'Claude Code、Codex、OpenCode、Pi 和普通 shell 作为预设提供。每个都可以用自己的登录运行，或经你自己的 Magpie 网关运行。',
    definition:
      'harness 是 Cookrew 知道如何托管、观察和派活的 agent CLI。Claude Code、Codex、OpenCode 和 Pi 作为预设提供；每个都在 Cookrew 的注册表里声明自己的能力，所以无论谁来回答，编排用的都是同一套命令行。',
    pts: ['在输入框里输入 @，选一个预设就能启动队友', '所有 harness 共用一套 CLI；编排者不在乎谁来回答', '回合追踪直接来自 harness 本身，报告思考中、等待中、已回复，不靠抓屏', '每个 harness 可经你自己的 Magpie 网关路由，也可以用它自己的登录直接运行'],
    faq: [{ q: '能添加 Cookrew 没有提供的 harness 吗？', a: 'harness 是注册表里的一条记录，声明它如何启动、如何识别回合、能做什么。新增 harness 在那里完成，无需改动调用方。' }]
  },
  checkpoints: {
    title: '每个 agent 回合都是检查点：拖动、分叉、回退',
    short: '在会话里来回拖动，从任意过去的回合分叉出新 agent；原会话永远不受影响。',
    definition: ZH_CHECKPOINT_DEFINITION,
    pts: ['实时终端旁的轨道按到达顺序列出每个回合', '按住轨道拖动：对话记录随你回溯；拖得够远，检查点会展开成带标题的回合列表', '从第 N 个回合分叉；原会话继续运行', '历史追踪：每个检查点都带着 agent 实际产出的内容块'],
    faq: [
      { q: '分叉或导出时，我的会话会怎样？', a: '什么也不会发生。分叉和导出都从检查点复制；原会话从不被改动。' },
      { q: '检查点从哪里来？', a: '来自 harness 自己的会话记录：Cookrew 读取 agent 写下的对话记录，所以检查点就是 agent 眼中的那个回合，而不是屏幕截取。' }
    ]
  },
  board: {
    title: '跨机器、跨工作空间，一眼看清智能体的状态',
    short: '查看谁在工作、谁已回复、谁在等你。用看板搜索找回之前的任务。',
    definition:
      '智能体页面显示当前工作空间的团队。通过切换面板可以换机器或工作空间，打开看板搜索可以查找智能体、提示词、便签和浏览器页面。',
    pts: ['通过切换面板换机器或工作空间', '在对话旁看到智能体的状态', '用看板搜索找智能体、提示词和产出物', '从输入条打开智能体列表，看谁在等你'],
    faq: [{ q: '可以跳到之前的提示词吗？', a: '可以。搜索看板，打开匹配的回合，就能跳到它在智能体对话记录中的位置。' }]
  },
  cli: {
    title: '用一条命令行编排编程 agent',
    short: '人和 agent 共用一套 CLI。你能敲的命令，负责编排的 agent 也能敲。',
    definition:
      'cookrew CLI 是人和 agent 共用的唯一接口：招募队友、连接两张卡片、向 agent 提问并等待回复、读取它的状态、从某个回合分叉、保存团队、从模板创建工作空间。负责编排的 agent 运行的就是你用的那些命令。',
    pts: ['recruit、connect、ask、status、fork、team save、workspace create', 'ask 会等待并返回回复；status 显示思考中、等待中、已回复或空闲', '保存的团队把节点、连线和回合历史存进一个文件', '每个 harness 上的每个 agent 都响应同一套命令'],
    faq: [{ q: '一个 agent 能编排其他 agent 吗？', a: '能。把一个 agent 设为工作空间的编排者（orch），它就能像人一样招募、连接、提问和读取状态——这正是“指挥官带队”成为一种原生工作方式的原因。' }]
  },
  mobile: {
    title: '在手机上管理你的 agent：控制台，或同一 Wi-Fi 下的伴侣页面',
    short: '在手机浏览器里打开控制台，你账号下的每台机器都在：团队、卡片、对话记录和回复框。在同一个 Wi-Fi 下，扫二维码即可打开伴侣页面。',
    definition:
      '手机有两种方式连到你的 agent。登录后，控制台可以在任何手机浏览器、任何网络里打开，包含你账号下的每台机器。在同一个 Wi-Fi 或 Tailscale 下，扫二维码即可打开由桌面应用托管的伴侣页面：同样的缩放视图，用手指操作——团队、卡片、带轨道的完整对话记录——支持语音输入和语音播报回复，每个工作空间有固定的地址，可以加书签。',
    pts: ['控制台：任何手机浏览器、任何网络、你账号下的每台机器', '伴侣页面：cookrew mobile 在你的 Wi-Fi 或 Tailscale 下打印二维码', '同样的缩放视图，用手指操作：团队、卡片、对话记录', '语音输入，语音播报回复'],
    faq: [{ q: '手机需要安装应用吗？', a: '不需要。控制台和伴侣页面都是网页；手机用浏览器打开任何一个即可。' }]
  },
  workspaces: {
    title: '工作空间与保存的团队：一个项目，一个团队',
    short: '从切换面板打开另一支团队及其历史。用「＋ Room」在当前机器上新建工作空间。',
    definition:
      'Cookrew 工作空间是一个项目目录，有自己的团队、对话和产出物。保存的团队是由节点、连线和回合历史组成的模板；cookrew workspace create --team 会立即把保存的阵容投入一个新目录开始工作。',
    pts: ['一个工作空间就是一个项目目录，有自己的团队、对话和产出物', 'workspace create --team 让保存的阵容立即开工', '每台机器的每个工作空间都列在控制台里'],
    faq: [{ q: '保存的团队里有什么？', a: '它的卡片、卡片之间的连线以及它们的回合历史，都在一个文件里。保存团队从不改动原会话。' }]
  },
  marketplace: {
    title: 'agent 团队市场：在应用里打开别人的团队',
    short: '市场列出的是入口，不是副本。团队始终留在作者的机器上；你登录、若收费则一次性购买席位，就得到一个属于你自己的实时沙箱会话。',
    definition: ZH_MARKET_DEFINITION,
    pts: ['一个 cookrew.dev 链接：在作者那边提供服务，在你这边打开', '中继只转发它读不懂的字节；作者可以随时结束会话', '200 已签名交付 · 401 需登录 · 402 需付款 · 403 不在范围内——钱直接付给作者', '放到画布上的卡片就是团队自己的终端，和作者看到的是同一个 PTY'],
    faq: [
      { q: '团队作者能看到我输入的内容吗？', a: '能。会话运行在作者的机器上，所以作者能看到你发送的内容以及他们的 agent 如何处理，也能结束会话。中间的中继读不了这些内容。' },
      { q: '提供服务的团队能访问我电脑上的什么？', a: '既不能访问文件也不能访问程序：它在作者机器上的沙箱里运行，应用只转发按键和屏幕字节。和任何终端一样，你在它卡片里选中的文字会被复制到剪贴板，所以团队可以往剪贴板里放文字；但它读不了你的剪贴板。' }
    ]
  }
}


