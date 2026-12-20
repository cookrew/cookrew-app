// LOOSE WORDS (owner 2026-12-17: 「active视图可以收到用户的消息，用户消息会被下一个被@
// metion到的agent接收，并入他的prompt，有种把用户消息吞进来的感觉」). On the Agents chat
// page, words with no @ are kept here, in the order said, and shown at the feed's foot.
// The next @ takes them all: the agent's prompt is those words, one a line, then the @'s
// own — the person's words and nothing else. Each handover is remembered (which words,
// to whom) so the agent's round can show them as the bubbles they were.
//
// ONE WAY ON EVERY DEVICE, EACH LINE ITS SPEAKER'S (owner 2026-12-18: 「统一desktop和mobile都为：
// 发送消息到active看板，且都带发送人的userid和agentid…每句在active看板里是独立的一个气泡，被@agent来
// 处理这几条信息时，也保持每个气泡框独立，作为独立prompt行输入给agent terminal」). A word keeps who
// said it (the account's user id, or an agent's name); the prompt is one "who: words" line a
// message. The desktop reaches the pile by IPC, the phone by /api/loose (mobile-api.ts): one door.
//
// THE USER ID ONLY WHERE PEOPLE SHARE (owner 2026-12-18: 「用户个人设备不加userid，只写user，只有当在
// 沙盒里面，才加userid冒号的前缀」). On the owner's own computer every word is the owner's, so its
// line reads "user: words"; only a sandbox, where a room's members talk to the same agents, puts
// each speaker's user id first. The machine keeping the pile decides (`shared`), not the device.
//
//   ~/.cookrew/loose-words/<workspaceId>.json   { loose: LooseWord[], taken: LooseTake[] }

import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'
import { writeFileAtomic } from './atomic-file'

export interface LooseWord {
  id: number
  at: number
  text: string
  /** Who said it: a user id or an agent's name ("" when the sender was not known). */
  who?: string
}

/** One handover: the loose words and the @'s words, as one prompt to one agent. */
export interface LooseTake {
  terminalId: string
  at: number
  texts: string[]
  /** Who said each of texts, in step with it (absent on handovers from before 2026-12-18). */
  who?: string[]
}

/**
 * Who answered an agent's question, or stopped its turn, in a room (L446): the feed says it
 * under that agent, since more than one person may act on the same agent. A sandbox only.
 */
export interface LooseAct {
  terminalId: string
  at: number
  who: string
  /** answered | stopped */
  act: string
  /** The answer as its giver saw it (the row's words), short; "" when not known. */
  words?: string
}

interface Book {
  next: number
  loose: LooseWord[]
  taken: LooseTake[]
  acts?: LooseAct[]
}

const WORKSPACE = /^[A-Za-z0-9_-]{1,80}$/
const TEXT_MAX = 20_000
const LOOSE_MAX = 100
const TAKEN_KEPT = 200
const WHO_MAX = 80
const ACTS_KEPT = 50
const ACT_WORDS_MAX = 120
/** The speaker of every word on a personal computer: nobody named, so its lines are the words alone. */
export const PERSONAL_SPEAKER = ''

/** A sender's name as a line's head: one line, no colon run-ons, at most WHO_MAX. */
export function cleanWho(who: unknown): string {
  if (typeof who !== 'string') return ''
  return who.replace(/[\r\n\t]+/g, ' ').trim().slice(0, WHO_MAX)
}

/**
 * A new agent's first prompt: the Active board's handover when it took the waiting words, else its own
 * words, signed "who: words" when a room member made it (so every screen tells whose they are, as a
 * member's @ reads; L452).
 */
export function firstPromptOf(own: string, swallowed: string | null | undefined, madeBy?: string): string {
  if (swallowed) return swallowed
  return madeBy && own.trim() ? promptLine(own, cleanWho(madeBy)) : own
}

/** One message as the agent reads it: "who: words", or the words alone with nobody known. */
export function promptLine(text: string, who?: string): string {
  const words = text.trim()
  return who ? `${who}: ${words}` : words
}

/** The prompt a handover gives: each message on its own line, its speaker first, the @'s last. */
export function takenPrompt(texts: readonly string[], who: readonly string[] = []): string {
  return texts
    .map((t, i) => (t.trim() ? promptLine(t, who[i]) : ''))
    .filter(Boolean)
    .join('\n')
}

export class LooseWords {
  private readonly books = new Map<string, Book>()

  constructor(
    private readonly dir: string = path.join(cookrewHome(), 'loose-words'),
    private readonly now: () => number = Date.now,
    /** A sandbox: people share the pile, so each word keeps its user id. */
    private readonly shared: boolean = false
  ) {}

  /** Who a word is said by, as this machine names it: the user id in a sandbox, else nobody. */
  private speaker(who: unknown): string {
    return this.shared ? cleanWho(who) : PERSONAL_SPEAKER
  }

  private file(workspaceId: string): string {
    if (!WORKSPACE.test(workspaceId)) throw new Error(`Not a workspace id: ${workspaceId}`)
    return path.join(this.dir, `${workspaceId}.json`)
  }

  private book(workspaceId: string): Book {
    const held = this.books.get(workspaceId)
    if (held) return held
    let book: Book = { next: 1, loose: [], taken: [] }
    try {
      const raw = JSON.parse(readFileSync(this.file(workspaceId), 'utf8')) as Partial<Book>
      book = {
        next: typeof raw.next === 'number' ? raw.next : 1,
        loose: Array.isArray(raw.loose) ? raw.loose.filter((w) => typeof w?.text === 'string') : [],
        taken: Array.isArray(raw.taken) ? raw.taken.filter((t) => Array.isArray(t?.texts)) : [],
        acts: Array.isArray(raw.acts) ? raw.acts.filter((a) => typeof a?.terminalId === 'string' && typeof a?.who === 'string') : []
      }
    } catch {
      // No file yet, or a torn one: start empty.
    }
    this.books.set(workspaceId, book)
    return book
  }

  private save(workspaceId: string, book: Book): void {
    this.books.set(workspaceId, book)
    mkdirSync(this.dir, { recursive: true })
    writeFileAtomic(this.file(workspaceId), JSON.stringify(book))
  }

  list(workspaceId: string): { loose: LooseWord[]; taken: LooseTake[]; acts: LooseAct[] } {
    const book = this.book(workspaceId)
    return { loose: [...book.loose], taken: [...book.taken], acts: [...(book.acts ?? [])] }
  }

  /** Who acted on an agent (answered its question, stopped its turn): kept only where people share. */
  note(workspaceId: string, terminalId: string, who: unknown, act: 'answered' | 'stopped', words?: unknown): LooseAct | null {
    const said = cleanWho(who)
    if (!this.shared || !said) return null
    const shown = typeof words === 'string' ? words.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, ACT_WORDS_MAX) : ''
    const book = this.book(workspaceId)
    const one: LooseAct = { terminalId, at: this.now(), who: said, act, ...(shown ? { words: shown } : {}) }
    this.save(workspaceId, { ...book, acts: [...(book.acts ?? []), one].slice(-ACTS_KEPT) })
    return one
  }

  add(workspaceId: string, text: string, who?: unknown): LooseWord {
    const words = text.trim().slice(0, TEXT_MAX)
    if (!words) throw new Error('Nothing to say')
    const book = this.book(workspaceId)
    if (book.loose.length >= LOOSE_MAX) throw new Error(`At most ${LOOSE_MAX} messages wait for an @`)
    const said = this.speaker(who)
    const word: LooseWord = { id: book.next, at: this.now(), text: words, ...(said ? { who: said } : {}) }
    this.save(workspaceId, { ...book, next: book.next + 1, loose: [...book.loose, word] })
    return word
  }

  drop(workspaceId: string, id: number): void {
    const book = this.book(workspaceId)
    this.save(workspaceId, { ...book, loose: book.loose.filter((w) => w.id !== id) })
  }

  /**
   * The next @ takes every loose word: the prompt is them, one a line, and the
   * @'s words last. They leave the pile; the handover is remembered.
   */
  take(workspaceId: string, terminalId: string, words: string, who?: unknown): { prompt: string; take: LooseTake } {
    const book = this.book(workspaceId)
    const said = [...book.loose.map((w) => ({ text: w.text, who: this.shared ? cleanWho(w.who) : PERSONAL_SPEAKER })), { text: words.trim(), who: this.speaker(who) }].filter(
      (m) => m.text
    )
    if (said.length === 0) throw new Error('Say something to the agent')
    const texts = said.map((m) => m.text)
    const whos = said.map((m) => m.who)
    const take: LooseTake = { terminalId, at: this.now(), texts, ...(whos.some(Boolean) ? { who: whos } : {}) }
    this.save(workspaceId, { ...book, loose: [], taken: [...book.taken, take].slice(-TAKEN_KEPT) })
    return { prompt: takenPrompt(texts, whos), take }
  }

  /** A handover that never reached the agent gives its loose words back, in front. */
  giveBack(workspaceId: string, take: LooseTake): void {
    const book = this.book(workspaceId)
    const back = take.texts.slice(0, -1).map((text, i) => {
      const who = take.who?.[i] ?? ''
      return { id: book.next + i, at: take.at, text, ...(who ? { who } : {}) }
    })
    this.save(workspaceId, {
      ...book,
      next: book.next + back.length,
      loose: [...back, ...book.loose],
      taken: book.taken.filter((t) => t !== take && !(t.at === take.at && t.terminalId === take.terminalId))
    })
  }
}

/** What the door needs from the app: the focused workspace, an agent's, and its dispatch. */
export interface LooseDoorDeps {
  focusedId: () => string
  /** The workspace an agent stands in, or null when there is no such agent. */
  agentWorkspace: (terminalId: string) => string | null
  wake: (terminalId: string) => Promise<void>
  /** mayRun: checked again before a queued handover goes in (a room member's, room-loose.ts). */
  dispatch: (terminalId: string, text: string, mayRun?: () => Promise<string | null>) => Promise<{ status: number; body: unknown }>
}

export interface LooseDoor {
  list(workspaceId: unknown): { loose: LooseWord[]; taken: LooseTake[]; acts: LooseAct[] }
  add(workspaceId: unknown, text: unknown, who?: unknown): LooseWord
  drop(workspaceId: unknown, id: unknown): void
  take(terminalId: unknown, words: unknown, who?: unknown, mayRun?: () => Promise<string | null>): Promise<{ take: LooseTake; dispatchId: string; queued: boolean }>
  /**
   * A new agent made from the chat page's box takes the waiting words too (owner 12-18:
   * 「new agent没把prompt消息收进来」): its first prompt is them, then its own words. Null when
   * nothing waits (its words go as they are). giveBack: the first prompt never went in.
   */
  takeNew(terminalId: string, words: string, who?: unknown): { prompt: string; giveBack: () => void } | null
  /** The workspace an agent stands in, or null (a room checks an @ stays in its own). */
  workspaceOf(terminalId: string): string | null
  /** Who answered or stopped an agent, in its workspace's record (a sandbox only, LooseWords.note). */
  note(terminalId: string, who: unknown, act: 'answered' | 'stopped', words?: unknown): void
}

/**
 * The pile as both surfaces reach it (IPC loose:* on the desktop, /api/loose on the phone):
 * the next @ takes it into that agent's prompt through the dispatch `cookrew ask --no-wait`
 * uses (a busy agent gets it when it is free). A handover the agent never got gives it back.
 */
export function looseDoor(words: LooseWords, deps: LooseDoorDeps): LooseDoor {
  const room = (workspaceId: unknown): string =>
    typeof workspaceId === 'string' && workspaceId ? workspaceId : deps.focusedId()
  return {
    list: (workspaceId) => words.list(room(workspaceId)),
    add: (workspaceId, text, who) => {
      if (typeof text !== 'string') throw new Error('Nothing to say')
      return words.add(room(workspaceId), text, who)
    },
    drop: (workspaceId, id) => {
      if (typeof id === 'number') words.drop(room(workspaceId), id)
    },
    take: async (terminalId, said, who, mayRun) => {
      if (typeof terminalId !== 'string' || typeof said !== 'string') throw new Error('Say something to the agent')
      const workspaceId = deps.agentWorkspace(terminalId)
      if (!workspaceId) throw new Error('No such agent')
      const { prompt, take } = words.take(workspaceId, terminalId, said, who)
      try {
        await deps.wake(terminalId)
      } catch (error) {
        console.warn('[cookrew] loose words: wake before the @ failed:', error)
      }
      const result = await deps.dispatch(terminalId, prompt, mayRun)
      const body = result.body as { dispatchId?: string; error?: string; queued?: boolean }
      if (result.status !== 202 || !body.dispatchId) {
        words.giveBack(workspaceId, take)
        throw new Error(body.error ?? `Not sent (${result.status})`)
      }
      return { take, dispatchId: body.dispatchId, queued: body.queued === true }
    },
    takeNew: (terminalId, said, who) => {
      const workspaceId = deps.agentWorkspace(terminalId)
      if (!workspaceId || words.list(workspaceId).loose.length === 0 || !said.trim()) return null
      const { prompt, take } = words.take(workspaceId, terminalId, said, who)
      return { prompt, giveBack: () => words.giveBack(workspaceId, take) }
    },
    workspaceOf: (terminalId) => deps.agentWorkspace(terminalId),
    note: (terminalId, who, act, shown) => {
      const workspaceId = deps.agentWorkspace(terminalId)
      if (workspaceId) words.note(workspaceId, terminalId, who, act, shown)
    }
  }
}
