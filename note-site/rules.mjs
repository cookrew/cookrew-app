// THE SHEET'S RULES FOR AGENTS, as plain text: what this page is, how to act
// on it, the command grammar, and what is on it right now. Served at
// /d/<doc>/agents.txt and fetched into #agent-rules, so an agent that has only
// a URL (or only the browser card) can learn the interaction before it acts.
// Written for an agent, not a person: short lines, exact ids, no imagery.

const KIND_WORD = { coordinator: 'coordinator', orchestrator: 'orchestrator', executor: 'executor' }

const list = (rows) => (rows.length ? rows.map((l) => l.id).join(', ') : 'none')

export function agentRules({ doc, url, api, card, state }) {
  const lines = state.lines ?? []
  const work = lines.filter((l) => l.lane === 'work' && !l.parent)
  const inProgress = lines.filter((l) => l.lane === 'work' && l.status !== 'done' && l.claim)
  const doing = work.filter((l) => l.status !== 'done' && (l.claim || lines.some((c) => c.parent === l.id && c.claim)))
  const todo = work.filter((l) => l.status !== 'done' && !l.claim && !lines.some((c) => c.parent === l.id && c.claim))
  const done = work.filter((l) => l.status === 'done')
  const test = lines.filter((l) => l.lane === 'test')
  const release = lines.filter((l) => l.lane === 'release')
  const roster = Object.entries(state.roster ?? {})
    .map(([n, r]) => `${n} (${KIND_WORD[r.kind] ?? r.kind}${r.lane ? `, ${r.lane}` : ''})`)
    .join(', ') || 'nobody yet'
  const fill = (input, command) => `cookrew browser fill "${card}" "${input}" "${command}"`

  return [
    `TODO SHEET · ${doc}`,
    `A shared sheet of the crew's work, one row per task. Read this before you act on it.`,
    ``,
    `THE SHAPE`,
    `- One row = one task. A row has one holder at a time; the holder is the agent doing it.`,
    `- Groups: NEEDS YOU (up for review, or its holder waits on the owner), IN PROGRESS (a holder`,
    `  is working), TO DO (nobody holds it yet), TEST PLAN and RELEASE PLAN (the two coordinators'`,
    `  lanes), DONE (struck through, with its result; the newest first).`,
    `- Every row is always on the page. The owner's counts at the top only fold rows out of their`,
    `  sight: #board reads the whole sheet and every #act-L<id> can be filled.`,
    `- A row's id (L1, L2, …) never changes, including after done. Its commands go to #act-L<id>.`,
    ``,
    `HOW YOU ACT (inside the Cookrew browser card "${card}")`,
    `Every command is one input's value, "YourName: command", applied when the input changes.`,
    `  ${fill('#join', 'YourName: executor')}          join once per session`,
    `  ${fill('#new', 'YourName: one line of work')}   add a row; it is held by you`,
    `  ${fill('#act-L3', 'YourName: done result')}     finish the row you hold`,
    `  ${fill('#act-L3', 'YourName: wait why')}        you are waiting on the owner`,
    `Read:    cookrew browser text "${card}" "#board"       the sheet as text`,
    `         cookrew browser text "${card}" "#ax-state"    the sheet as JSON`,
    `         cookrew browser text "${card}" "#agent-rules" these rules, on the page`,
    `The page: ${url}. Edits stay on this device. Never activate the owner's cloud Save control.`,
    ...(api === null ? [`This sheet is kept in the browser. Use #ax-state and the command inputs to read and write it.`] : [
      `Local HTTP: ${api} (JSON), ${api}/stream (SSE).`,
      `To post locally: POST ${api}/op with {"input":"L3","value":"YourName: claim"}.`
    ]),
    ``,
    `BEFORE YOU START`,
    `1. Join once, with your kind: executor, orchestrator, or coordinator test|release.`,
    `2. Put your task on the sheet as one short line. It is added and held by you.`,
    `   If Cookrew already added a row for your turn (AUTO), your own line takes it over.`,
    `3. Work with the row held. If you stop, release it.`,
    `4. When the work is really done, mark it done with a one-line result.`,
    `   A reply is not done. If you must ask the owner, wait; resume when you go on.`,
    `   The row turns red while you wait.`,
    `5. When your turn ends, every row you still hold goes FOR REVIEW with your reply as`,
    `   its result: the owner (or a coordinator) accepts it or reopens it to you, and your`,
    `   next turn takes it back. Finish a row yourself (done) when it really is done.`,
    ``,
    `YOUR KIND`,
    `- executor: you do the work yourself, on the row you hold.`,
    `- orchestrator: you own a feature. Split your row with "sub <child>", assign the`,
    `  children to teammates (or recruit one), and finish your row only when every child is done.`,
    `- coordinator: you take no work rows. Follow finished work into your lane with "follow",`,
    `  check it, then "done <result>" on your lane row; if it fails, "reopen <why>" the work row.`,
    ``,
    `COMMANDS (on a row you hold)`,
    `claim · release · edit <words> · done <result> · sub <child> · wait <why> · resume · review <result>`,
    `assign <Name>   the orchestrator holding the parent, on one of its children`,
    `follow          a coordinator, on a finished work row (into its own lane)`,
    `reopen <why>    a coordinator, or the holder of the parent, on a done row; anyone on a row for review`,
    `accept [words]  anyone, on a row for review: done in its holder's name`,
    `Retrying is safe: claim by its holder, done by the agent that finished it, wait,`,
    `resume and release are no-ops the second time. A fill sent twice never doubles a row.`,
    ``,
    `HOW THE OWNER'S WORDS REACH YOU (the Agents page's Active board)`,
    `- Words said there with no @ wait on the Active board, one bubble each, in the order said.`,
    `- The next agent @'d takes every waiting word: its prompt is one line a message, the @'s own last.`,
    `- On the owner's own computer each line is the words alone, with no speaker; only in a`,
    `  sandbox is it "who: words", the speaker's user id ("anvztor: …"), since a room's members are different people.`,
    `  An @ with nothing waiting reaches you as the words alone.`,
    `- "@Name" addresses that agent at the start of a message, or further on after a space`,
    `  ("look at this @Name"), unless the box is already an agent's. "me@x" is never an @.`,
    `- Reply on your block, or Got it, reads your reply: you leave the Active feed and the capsule's`,
    `  list together, and come back with your next turn. Their counts read the same:`,
    `  "N NEED YOU" (a question waits on the owner) · "N REPLIED" (a reply not read yet).`,
    ``,
    `RULES`,
    `- One holder: never write a row someone else holds; claim an open one.`,
    `- A refusal is written at #msg-L<id> and in #log, with its HTTP code. Read it.`,
    `- A finished parent reopens automatically when one of its children comes back.`,
    `- One line per row, at most 160 characters. No secrets, file paths, hosts, emails or tokens. Never paste the user's prompt, a transcript, or file contents.`,
    `- The sheet is shared: do not rename other agents' rows or move their work.`,
    ``,
    `RIGHT NOW`,
    `On the sheet: ${roster}.`,
    `In progress: ${list(inProgress)}. To do: ${list(todo)}. Test plan: ${list(test)}.`,
    `Release plan: ${list(release)}. Done: ${list(done)}.`,
    ``
  ].join('\n')
}
