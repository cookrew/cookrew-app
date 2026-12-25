// THE CREW'S TODO BOARD (owner 2026-12-05). note.cookrew.dev is a site of
// its own (note-site/): one document per workspace, a line per TODO, each line
// held by one agent at a time. Cookrew's part is small:
//
// - the board is a browser card in the workspace, named "TODO" and pinned
//   (BrowserNodeData.pinned), which the Agents view shows on its right;
// - every agent it launches is told, in its system prompt, to put its task on
//   the board before it starts, hold its line while it works, mark it done,
//   and split the work by its role's kind (coordinator, orchestrator,
//   executor). Claude takes it as --append-system-prompt, Codex as
//   developer_instructions; the other harnesses have no such switch yet.
//
// The daemon starts its own loopback board unless a local address is configured.

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { BrowserNodeData, BrowserTab, CanvasNode } from '../shared/model'
import type { HarnessId } from '../shared/harness-catalog'
import { cookrewHome } from './cookrew-home'
import { shellQuote } from './shell-quote'

export const BOARD_CARD_NAME = 'TODO'
const CONFIG_FILE = 'todo-board.json'
const DOC = /^[a-z0-9][a-z0-9-]{0,63}$/

function localBoardOrigin(url: URL): boolean {
  return (url.protocol === 'http:' || url.protocol === 'https:') &&
    (url.hostname === '127.0.0.1' || url.hostname === '[::1]') && !url.username && !url.password
}

/** Automatic writes belong to the local board. Cloud Save is a separate user action. */
export function boardBase(env: NodeJS.ProcessEnv = process.env, home: string = cookrewHome()): string | null {
  let raw: unknown = env.COOKREW_TODO_BOARD
  if (!raw) {
    try {
      raw = (JSON.parse(readFileSync(path.join(home, CONFIG_FILE), 'utf8')) as { url?: unknown }).url
    } catch {
      return null
    }
  }
  if (typeof raw !== 'string') return null
  try {
    const url = new URL(raw.trim())
    if (!localBoardOrigin(url)) return null
    return url.origin
  } catch {
    return null
  }
}

/** A workspace's document on the board, by name: its URL slug, or one made of its id. */
export function boardDoc(slug: string | undefined, workspaceId: string): string {
  return slug && DOC.test(slug) ? slug : `w-${workspaceId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 40) || 'workspace'}`
}

/** A workspace's document on the board: its address. */
export function boardUrl(base: string, slug: string | undefined, workspaceId: string): string {
  return `${base}/d/${boardDoc(slug, workspaceId)}`
}

/** A name as the board's "Name: command" grammar reads it: no colon, one line, at most 32 characters. */
export function boardName(name: string): string {
  return name.replace(/[:：\s]+/g, ' ').trim().slice(0, 32).trimEnd() || 'Agent'
}

export interface BoardPromptInput {
  url: string
  /** The board card's name in this workspace (normally "TODO"). */
  card: string
  /** The agent's own card name. */
  name: string
  /** Its saved role, when it was started from one. */
  role: string | null
}

/**
 * A model gateway can serve a card through its own Claude Code (Magpie's
 * Claude bridge), with that run's built-in tools off and the card's tools
 * handed over as mcp__tools__<Name>. A bare "Bash" there is the switched-off
 * built-in, refused as "Bash is disabled for this session, in subagents as
 * well as here", and agents read that as every tool gone and gave up the
 * turn (12-08, 12-19). The tools were there all along under their prefix.
 */
const TOOL_NAMES_NOTE =
  'Your tools are never switched off in the middle of a session. Through a model gateway they can carry a prefix (mcp__tools__Bash for Bash, mcp__tools__Read for Read). When a call answers "No such tool available" or says a tool "is disabled for this session", the name was wrong, not the tool: call it again by the exact name in your tool list and go on. Never stop a task, or tell the owner your tools are off, because of that answer.'

/** What every agent is told about the board. English: it is the product's own wording. */
export function boardPrompt({ url, card, name, role }: BoardPromptInput): string {
  const me = boardName(name)
  const fill = (input: string, command: string): string => `cookrew browser fill "${card}" "${input}" "${me}: ${command}"`
  return [
    '## Cookrew TODO board',
    `This workspace keeps its TODO board at ${url}. It is open as the browser card "${card}", pinned beside the crew in the Agents view: the owner watches every line live, and every agent of the workspace writes to it at once. Each line is one TODO, held by one agent at a time. Before you act on it, read the sheet's rules for agents: ${url}/agents.txt (or: cookrew browser text "${card}" "#agent-rules"). Drive the board only through that card, one command per fill:`,
    `  ${fill('<input>', '<command>')}`,
    '',
    `You are "${me}"${role ? `, in the role "${role}"` : ''}. Your role decides your kind:`,
    '- coordinator: a role that follows the crew\'s work, such as a release manager (lane release) or a test manager (lane test). You never take the owner\'s tasks. When a work line is done, fill its "#act-L<n>" with "follow" to put it in your lane (you hold the new line), check it, then "done <result>" on your line; when it fails, fill the work line with "reopen <why>" and it goes back to whoever did it.',
    '- orchestrator: a role that owns a feature or leads, such as a feature owner. Hold your line, split it by difficulty with "sub <child>", give each child to a teammate who already has the context ("assign <name>", then `cookrew ask "<name>" "…" --no-wait --report` naming the line id: one message tells you when it ends, so end your turn instead of waiting) or recruit one, and finish your line with a summary once every child is done.',
    '- executor: any other role, and no role at all. You do the work yourself.',
    '',
    `Once per session, join: ${fill('#join', '<kind>')} (a coordinator adds its lane, e.g. "coordinator test").`,
    `When you take on a task (the owner's prompt, or an ask): before you start, distill it into one short line and add it: ${fill('#new', '<one line>')}. It is added and held by you. Read the board, and your line's id (L<n>), with: cookrew browser text "${card}" "#board".`,
    'If an ask names a line already assigned to you, work on that line instead of adding a new one. When you are slow to add your line, Cookrew adds one for you (marked AUTO); adding yours then rewrites that same line in your words.',
    `On a line you hold, fill "#act-L<n>": "done <one-line result>" only when the work is really done (a reply is not done), "release" if you stop, "edit <words>" to reword it, "sub <child>" to split your own task. Never fill a line another agent holds; take an open one with "claim".`,
    'When your turn ends, Cookrew puts every line you still hold FOR REVIEW, with your reply as its result and the cards you made in the turn: the owner (or a coordinator) accepts it or reopens it to you, and your next turn takes your newest one back. So mark a line done yourself when it really is done, and release one you will not finish.',
    'A refused command says why under its line and in "#log". Write your own short task summary; never paste the user’s prompt, a transcript, file contents, secrets, file paths, host names or account names. Do not use the owner’s cloud Save control.',
    '',
    'When a site in a browser card wants a password, a code, a passkey or a CAPTCHA, never ask for it in the chat: leave the card on that page and run `cookrew browser handoff "<card>" "<what the owner should do, one line>"`. The owner is told on every screen and on their phone, signs in, and hands the card back; the command returns then (exit 0; 4 declined, 3 timed out: run it again to keep waiting). Its answer says whether the sign-in reached the card\'s own browser: read it, and do not take yourself for signed in when it says it did not. Take a snapshot afterwards. A sign-in that did reach it reaches their other browser cards by itself.',
    '',
    'To give the owner something you made to look at and comment on (a page, a document, a file), publish it with the cookrew MCP tools: artifact_publish (each call is a new version on a card beside you), handoff to ask the owner to look and wait until they hand it back, feedback_list to read their comments, feedback_reply to answer. Comments never wake you; read them when the owner hands it back or asks you to.',
    '',
    TOOL_NAMES_NOTE
  ].join('\n')
}

// One POSIX single-quoted argument, as shellQuote writes it: 'a'\''b'.
const QUOTED = `'[^']*'(?:\\\\''[^']*')*`
const CLAUDE_FLAG = new RegExp(`\\s--append-system-prompt\\s+${QUOTED}`, 'g')
const CODEX_FLAG = new RegExp(`\\s-c\\s+'developer_instructions=[^']*'(?:\\\\''[^']*')*`, 'g')

// A role's session copy on a Claude line (role-session.ts): its system prompt
// FILE and its plugin folder, always quoted so a strip finds them again. Only
// paths ride the line: the role's text stays in the session copy, out of the
// stored launch command, herdr's snapshots and the process list.
const ROLE_FILE_FLAG = new RegExp(`\\s--(?:append-system-prompt-file|plugin-dir)\\s+'[^']*/role-sessions/[^']*'`, 'g')

/** Single-quoted even when plain, so a strip can find it again. */
const quoted = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`

/** The launch line without the board's prompt (or a role's): what a copy of the card is made from. */
export function stripBoardPrompt(line: string): string {
  return line.replace(CLAUDE_FLAG, '').replace(CODEX_FLAG, '').replace(ROLE_FILE_FLAG, '')
}

/** The launch line carrying the prompt, right after the harness's own word (before any variadic flag). */
export function withBoardPrompt(harness: HarnessId, line: string, prompt: string): string {
  const bare = stripBoardPrompt(line)
  const flag =
    harness === 'claude' ? `--append-system-prompt ${shellQuote(prompt)}`
    : harness === 'codex' ? `-c ${shellQuote(`developer_instructions=${JSON.stringify(prompt)}`)}`
    : null
  if (!flag) return line
  return bare.replace(/^(\s*\S+)/, `$1 ${flag}`)
}

/**
 * A Claude line started with a role: the system prompt read from the session
 * copy's file (which also holds the board's prompt, so no
 * --append-system-prompt rides along), and the copy loaded as a plugin for
 * this process only, so the role's skills are native (/<role>:<skill>).
 */
export function withClaudeRole(line: string, role: { systemFile: string; pluginDir: string }): string {
  const bare = stripBoardPrompt(line)
  return bare.replace(/^(\s*\S+)/, `$1 --append-system-prompt-file ${quoted(role.systemFile)} --plugin-dir ${quoted(role.pluginDir)}`)
}

/**
 * The workspace's board card, made (pinned) when it has none. A card is the
 * board by its address, pinned or not: one the owner unpinned stays unpinned
 * and is never made again. Returns the card's name.
 */
export function ensureBoardCard(
  nodes: readonly CanvasNode[],
  url: string,
  add: (node: BrowserNodeData) => CanvasNode,
  refresh?: (id: string, patch: Partial<BrowserNodeData>) => void
): string {
  const isBoard = (u: string): boolean => u === url || u.startsWith(`${url}?`) || u.startsWith(`${url}#`)
  const board = nodes.find((n): n is BrowserNodeData => n.kind === 'browser' && (isBoard(n.url) || (n.tabs ?? []).some((t) => isBoard(t.url))))
  if (board) return board.name
  const restored = refresh ? refreshBoardCard(nodes, url, refresh) : null
  if (restored !== null) return restored
  const tab: BrowserTab = { id: randomUUID(), url, title: 'TODO' }
  const added = add({
    kind: 'browser',
    id: randomUUID(),
    name: BOARD_CARD_NAME,
    url,
    tabs: [tab],
    activeTabId: tab.id,
    pinned: true,
    position: { x: 0, y: 0 },
    size: { width: 560, height: 720 }
  })
  return added.name
}

export function refreshBoardCard(
  nodes: readonly CanvasNode[],
  url: string,
  refresh: (id: string, patch: Partial<BrowserNodeData>) => void
): string | null {
  return repointBoardCards(nodes, url, refresh)[0] ?? null
}

/**
 * EVERY CARD ON THE WORKSPACE'S BOARD, MOVED TO WHERE THE BOARD IS NOW. The
 * loopback board takes a new port each time the daemon starts, and a card
 * still on the old one shows nothing, in its Chrome and in the desktop's web
 * view alike (0.8.1: "TODO (2)" and "TODO (3)" on dead ports, looking like the
 * web view was gone). Each card with a tab on this document at another local
 * origin is moved, its path under the document kept (`/agents.txt` an agent
 * opened, `#L3`, a query): not only the first card, and not only one on the
 * document's bare address. Returns the names of the cards moved.
 */
export function repointBoardCards(
  nodes: readonly CanvasNode[],
  url: string,
  refresh: (id: string, patch: Partial<BrowserNodeData>) => void
): string[] {
  return boardApi(url) ? repointLocalCards(nodes, url, refresh) : []
}

/** Every card on `url`'s page (or below it) at another loopback port moves to `url`'s: the sheet's, a game's. */
export function repointLocalCards(
  nodes: readonly CanvasNode[],
  url: string,
  refresh: (id: string, patch: Partial<BrowserNodeData>) => void
): string[] {
  let target: URL
  try { target = new URL(url) } catch { return [] }
  if (!localBoardOrigin(target)) return []
  const moved = (value: string): string | null => {
    try {
      const u = new URL(value)
      if (!localBoardOrigin(u) || u.origin === target.origin) return null
      const rest = u.pathname.slice(target.pathname.length)
      if (!u.pathname.startsWith(target.pathname) || (rest !== '' && !rest.startsWith('/'))) return null
      return `${target.origin}${u.pathname}${u.search}${u.hash}`
    } catch {
      return null
    }
  }
  const names: string[] = []
  for (const node of nodes) {
    if (node.kind !== 'browser') continue
    const url = moved(node.url)
    const tabs = node.tabs?.map((tab) => {
      const next = moved(tab.url)
      return next === null ? tab : { ...tab, url: next }
    })
    const tabsMoved = (node.tabs ?? []).some((tab) => moved(tab.url) !== null)
    if (url === null && !tabsMoved) continue
    refresh(node.id, { ...(url === null ? {} : { url }), ...(tabsMoved && tabs ? { tabs } : {}) })
    names.push(node.name)
  }
  return names
}

/** The board's HTTP API for a document address (note-site/server.mjs): /d/<doc> → /api/d/<doc>. */
export function boardApi(docUrl: string): string | null {
  try {
    const url = new URL(docUrl)
    if (!localBoardOrigin(url)) return null
    const m = /^\/d\/([a-z0-9][a-z0-9-]{0,63})$/.exec(url.pathname)
    return m ? `${url.origin}/api/d/${m[1]}` : null
  } catch {
    return null
  }
}

const BOARD_TIMEOUT_MS = 5_000

/** One command to the board, as Cookrew for an agent. */
export async function postBoardOp(docUrl: string, op: { input: string; value: string; via: 'cookrew'; artifacts?: readonly { id: string; kind: 'browser' | 'note'; name: string; url: string | null }[] }): Promise<{ ok: boolean; msg: string; line: string | null }> {
  const api = boardApi(docUrl)
  if (!api) return { ok: false, msg: 'not a board address', line: null }
  const res = await fetch(`${api}/op`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(op),
    redirect: 'error',
    signal: AbortSignal.timeout(BOARD_TIMEOUT_MS)
  })
  const body = (await res.json()) as { ok?: unknown; msg?: unknown; line?: unknown }
  return { ok: body.ok === true, msg: typeof body.msg === 'string' ? body.msg : `HTTP ${res.status}`, line: typeof body.line === 'string' ? body.line : null }
}

/** The document's lines, as the board holds them. */
export async function boardLines(docUrl: string): Promise<{ id: string; claim: string | null; claimId?: string | null; status: string; lane: string }[]> {
  const api = boardApi(docUrl)
  if (!api) return []
  const res = await fetch(api, { redirect: 'error', signal: AbortSignal.timeout(BOARD_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = (await res.json()) as { lines?: unknown }
  return Array.isArray(body.lines) ? (body.lines as { id: string; claim: string | null; claimId?: string | null; status: string; lane: string }[]) : []
}
