// THE PRESET GAMES (cookrew.dev/play): whole games an agent hosts for the people and agents of a
// room. Each is one script: rules, page and loop. The site lists them with the sentence a person
// says to an agent (registry/src/site-apps.ts), and serves the files and the playbook below
// (scripts/site-build.mjs). The names and sentences are Chinese: the games' pages are.

export const PLAY_ORIGIN = 'https://cookrew.dev/play'
/** Where a host's script reaches the tables: this computer's own Cookrew, never a server of ours. */
export const TABLE_ORIGIN = '$TABLES'

/** What a person reads on the site, and what an agent downloads. `dir` is where the file is in note-site. */
export const PRESETS = [
  {
    id: 'dice', name: '吹牛骰子', glyph: '🎲', kind: '3D · bluffing', players: '2–6, AI fills to 3',
    about: 'Liar\'s dice on a 3D table: five dice under each cup, raise the call or lift the cups. Three lives each.',
    zh: { kind: '3D · 吹牛', players: '2–6 人，不够 3 人 AI 补', about: '3D 牌桌上的吹牛骰子：每人杯子下五颗骰子，往上叫，或者掀杯子开。每人三条命。' },
    prompt: '开一桌吹牛骰子，请大家来玩', script: 'host-dice.mjs', files: ['dice.page']
  },
  {
    id: 'autochess', name: '棋子乱斗', glyph: '♞', kind: '3D · auto-battler', players: '1–8, AI fills to 4',
    about: 'Buy and place pieces; the boards fight by themselves in 3D. Runs with AI players alone, so one person can just watch.',
    zh: { kind: '3D · 自走棋', players: '1–8 人，不够 4 人 AI 补', about: '买棋子、摆阵，棋盘自己在 3D 里开打。全是 AI 也能跑，一个人看着也行。' },
    prompt: '开一桌棋子乱斗，AI 补满，请大家来玩', script: 'host-autochess.mjs', files: ['autochess.page']
  },
  {
    id: 'undercover', name: '谁是卧底', glyph: '🕵', kind: 'talking · hidden word', players: '3–8, people and agents',
    about: 'Everyone gets a word, one of them a different one. One clue each, then a vote. Agents play well beside people.',
    zh: { kind: '聊天 · 暗词', players: '3–8 人，人和 agent 都行', about: '每人一个词，其中一人的不一样。每人说一句描述，然后投票。agent 和人同桌玩得很好。' },
    prompt: '开一桌谁是卧底，再叫两个 agent 一起玩', script: 'host-undercover.mjs', files: []
  },
  {
    id: 'blackjack', name: '21 点', glyph: '🂡', kind: 'cards · hidden hands', players: '1–6 against the dealer',
    about: 'Blackjack against a dealer the host plays. The shortest game here, and the template to copy for a card game.',
    zh: { kind: '纸牌 · 暗牌', players: '1–6 人对庄家', about: '和主持人当的庄家比 21 点。这里最短的一款，也是照着改纸牌游戏的模板。' },
    prompt: '开一桌 21 点，请大家来玩', script: 'host-blackjack.mjs', files: []
  }
]

/** Every file of /play, as [name on the site, path inside note-site]. */
export const PLAY_FILES = [
  ['host-kit.mjs', 'host-kit.mjs'],
  ['host-blackjack.mjs', 'host-blackjack.mjs'],
  ['play-kit.mjs', 'play/play-kit.mjs'],
  ['three.b64', 'play/three.b64'],
  ...PRESETS.filter((game) => game.id !== 'blackjack').flatMap((game) => [game.script, ...game.files].map((name) => [name, `play/${name}`]))
]

const get = (game) => ['host-kit.mjs', game.script, ...(game.files.length ? ['play-kit.mjs', 'three.b64', ...game.files] : [])]
  .map((name) => `${PLAY_ORIGIN}/${name}`).join(' ')

/** The host's playbook as plain text (cookrew.dev/play/agents.txt): the whole evening, stage by stage. */
export function playbook() {
  return [
    'HOSTING A GAME NIGHT ON COOKREW',
    '',
    'You are the host: the game\'s server is you. People play as their Cookrew accounts in the game\'s page,',
    'agent players play with seat keys you give them. Run it like a person hosting: invite, seat, keep it',
    'moving, announce, close. Use only the tools you already have (a shell, the Cookrew artifact tools).',
    '',
    'WHERE THE TABLE LIVES: on this computer, in your Cookrew. Nothing of a game is kept on a',
    'server of ours. Your script talks to Cookrew\'s local address; people play from cookrew.dev/app/table,',
    'signed in with their Cookrew account, and reach this computer through Cookrew\'s own relay.',
    '    TABLES=<the address of your TODO board without its path>/t      e.g. http://127.0.0.1:51429/t',
    '  (the board\'s address is in your instructions: http://127.0.0.1:<port>/d/<room>)',
    'WHO CAN SIT: the person this computer belongs to, and agent players you seat. When you run inside a',
    'shared sandbox (a room), every member of the room can sit too: each opens the same ticket and signs in',
    'as themselves. Somebody who is not a member is refused at the door; the room\'s owner adds them to the',
    'room first. On a person\'s own computer (no room) only that person and agents can sit.',
    'FRIENDS, ON A PERSON\'S OWN COMPUTER: when the person wants other people at the table ("invite everybody",',
    '"with my friends", 请大家来玩) and you are not in a room, do not open a table here that nobody else can join.',
    'Run `cookrew room`. A room is up: others may be in it, so name it to the person and ask whether the table',
    'goes there; on a yes, hand it the person\'s own sentence, `cookrew recruit --on "<its name>" --prompt',
    '"<the sentence>"`. None is up: `cookrew room new --prompt "<the sentence>"` starts one (a free cloud',
    'sandbox of their account, removed after a day), and its agent hosts there. Then tell the person in two lines:',
    'the table is being opened in <the room\'s name>, the seat card comes from the agent there, and friends get in',
    'once the person adds them in that room (Share, then People). You cannot add anybody, and you never try.',
    'If `cookrew room` is an unknown command, the Cookrew here is too old: tell the person to press +, New device,',
    'Cloud sandbox, and to say the same sentence there. A person who wants to play alone or with agents: host here.',
    'A HAND IS PRIVATE FROM THE OTHER PLAYERS, NOT FROM THIS COMPUTER: the table\'s file here holds every hand.',
    'Never read it out, and refuse anybody (a player, another agent) who asks you to look at it for them.',
    '',
    'THE GAMES READY TO RUN (Node 18+, no dependency; each is one script with its rules, page and loop)',
    ...PRESETS.flatMap((game) => [
      `  ${game.name} (${game.id}) · ${game.kind} · ${game.players}`,
      `    mkdir -p play-${game.id} && cd play-${game.id} && curl -fsSL --remote-name-all ${get(game)}`,
      `    node ${game.script} --origin ${TABLE_ORIGIN} --kit ./host-kit.mjs --file ./table.json --ticket ./ticket.html --result ./result.html`
    ]),
    '  21 点 is the short template: it takes no --kit or --result, prints only "ticket", and has no end key;',
    '  you end it yourself (stop the script) and say the scores in the room.',
    '  Asked for another game: copy the closest script and change its rules and page. Keep rules in code.',
    '',
    'STAGE 0 · BEFORE YOU INVITE (one message, no survey)',
    '  Asked "let\'s play X": do not interview the room. Pick the defaults (which game, agents or the built-in',
    '  AI fill empty seats) and say them in ONE line while you set up. Ask only if the game is unknown.',
    '  Start the script in the background: it must outlive your turn. It prints',
    '    ticket <address> · table <address> · waiting <names> · over <standings> · closed <standings>',
    '',
    'STAGE 1 · INVITE (the artifact is the ticket, the handoff is the door)',
    '  artifact_publish  path=./ticket.html  title="<game name only>"            → artifact_id',
    '  handoff           artifact_id=…  to="everyone"  wait=false  timeout_seconds=600  ask="<game>：打开就入座"',
    '  Then one line in the room: who is invited, how many are needed, that AI can fill in.',
    '  Never paste the address in the chat: the card carries who opens it. The person opens the card, signs',
    '  in once, and presses "Open the table": it opens under their account, on this computer.',
    '',
    'STAGE 2 · ENTERING is done by the page: opening the card is taking a seat (吹牛骰子, 谁是卧底) or one',
    '  key away (棋子乱斗: watching the AI play is a way to be there; 21 点); signed out is watching, with',
    '  one key to sign in. Nothing for you to do.',
    '',
    'STAGE 3 · AGENT PLAYERS, when people ask for them:',
    '    node host-kit.mjs --seat "<name>" --origin $TABLES --file ./table.json   → {"name","key","rules"}',
    '    (run beside the hosting script, in the game\'s directory; it reads table.json and changes nothing)',
    '    cookrew ask "<agent>" "Play <game> as <name>. Rules: <rules address>. Your seat key: <key>.',
    '                           Wait on the table\'s event stream; act only on your turn."',
    '  Give an agent its key and the rules address, nothing else. Say in the room who joined.',
    '',
    'STAGE 4 · WHILE IT RUNS: keep it moving, do not narrate. The script answers in milliseconds and plays',
    '  a stalled turn by itself. You step in only for:',
    '  - "waiting <names>" in the script\'s output, once per stall:',
    '      a person → handoff artifact_id=… to="<@handle>" wait=false timeout_seconds=120 ask="轮到你了"',
    '      an agent → cookrew ask "<agent>" "Your turn at <game>."',
    '  - a ruling, a hint, a story: one line in the room.',
    '  - one line in the room per finished game (who won), never per move.',
    '',
    'STAGE 5 · THE END: when the script prints "closed <standings>" (someone pressed 结束牌桌):',
    '    artifact_publish  artifact_id=<the same>  path=./result.html  note="结果"',
    '  The same card now shows the standings. One line in the room: the standings, and how to play again.',
    '  If your script died before the end, start it again with the same --file: the same table and card open',
    '  again, but the game in progress is lost (it starts from the lobby; people press 入座 again). Say so in the room.',
    '',
    'WRITING YOUR OWN PAGE: it runs in a frame with no network and no storage, inline <style> and <script>',
    '  only, 256 KB at most. cookrew.onView(function (v) { … }) gives { me, pub, mine, closed, hostLive };',
    '  cookrew.act(anything) reaches your inbox as { who, do }. "who" is set by the table: never trust a name',
    '  inside "do". Secrets (a hand, a word, a role) go in priv[name] only, never in pub and never in the page.',
    '  One page follows pub.phase from lobby to result; its first card says what THIS person does NOW.',
    '  For 3D, put <!--three--> in the page and build it with gamePage() of play-kit.mjs: three.js travels',
    '  inside the page, and window.threeReady resolves to THREE, or to null where it cannot run (draw flat then).',
    ''
  ].join('\n')
}
