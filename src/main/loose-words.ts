// LOOSE WORDS (owner 2026-12-17: 「active视图可以收到用户的消息，用户消息会被下一个被@
// metion到的agent接收，并入他的prompt，有种把用户消息吞进来的感觉」). On the Agents chat
// page, words with no @ are kept here, in the order said, and shown at the feed's foot.
// The next @ takes them all: the agent's prompt is those words, one a line, then the @'s
// own — the person's words and nothing else. Each handover is remembered (which words,
// to whom) so the agent's round can show them as the bubbles they were.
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
}

/** One handover: the loose words and the @'s words, as one prompt to one agent. */
export interface LooseTake {
  terminalId: string
  at: number
  texts: string[]
}

interface Book {
  next: number
  loose: LooseWord[]
  taken: LooseTake[]
}

const WORKSPACE = /^[A-Za-z0-9_-]{1,80}$/
const TEXT_MAX = 20_000
const LOOSE_MAX = 100
const TAKEN_KEPT = 200

/** The prompt a handover gives: each message on its own line, the @'s last. */
export function takenPrompt(texts: readonly string[]): string {
  return texts.map((t) => t.trim()).filter(Boolean).join('\n')
}

export class LooseWords {
  private readonly books = new Map<string, Book>()

  constructor(
    private readonly dir: string = path.join(cookrewHome(), 'loose-words'),
    private readonly now: () => number = Date.now
  ) {}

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
        taken: Array.isArray(raw.taken) ? raw.taken.filter((t) => Array.isArray(t?.texts)) : []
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

  list(workspaceId: string): { loose: LooseWord[]; taken: LooseTake[] } {
    const book = this.book(workspaceId)
    return { loose: [...book.loose], taken: [...book.taken] }
  }

  add(workspaceId: string, text: string): LooseWord {
    const words = text.trim().slice(0, TEXT_MAX)
    if (!words) throw new Error('Nothing to say')
    const book = this.book(workspaceId)
    if (book.loose.length >= LOOSE_MAX) throw new Error(`At most ${LOOSE_MAX} messages wait for an @`)
    const word: LooseWord = { id: book.next, at: this.now(), text: words }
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
  take(workspaceId: string, terminalId: string, words: string): { prompt: string; take: LooseTake } {
    const book = this.book(workspaceId)
    const texts = [...book.loose.map((w) => w.text), words.trim()].filter(Boolean)
    if (texts.length === 0) throw new Error('Say something to the agent')
    const take: LooseTake = { terminalId, at: this.now(), texts }
    this.save(workspaceId, { ...book, loose: [], taken: [...book.taken, take].slice(-TAKEN_KEPT) })
    return { prompt: takenPrompt(texts), take }
  }

  /** A handover that never reached the agent gives its loose words back, in front. */
  giveBack(workspaceId: string, take: LooseTake): void {
    const book = this.book(workspaceId)
    const back = take.texts.slice(0, -1).map((text, i) => ({ id: book.next + i, at: take.at, text }))
    this.save(workspaceId, {
      next: book.next + back.length,
      loose: [...back, ...book.loose],
      taken: book.taken.filter((t) => t !== take && !(t.at === take.at && t.terminalId === take.terminalId))
    })
  }
}
