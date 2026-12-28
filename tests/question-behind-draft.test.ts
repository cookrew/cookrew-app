// CLAUDE'S QUESTION OVER A PERSON'S HALF-WRITTEN MESSAGE (2.1.358). It is drawn above the box with no
// cursor and takes no key: "Send or clear your message to answer · ctrl+s to stash". Cookrew types a
// draft into that box as it is written, read no menu there, and the person's own words hid the question
// from them (2026-12-25). The screens are a real Claude's.

import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMenuAnswerer } from '../src/main/menu-answer'
import { ProducerLease } from '../src/main/producer-lease'
import type { PtySession } from '../src/main/pty'
import { StashedDrafts } from '../src/main/stashed-draft'
import { TurnTracker } from '../src/main/turn-tracker'
import { briefId } from '../src/shared/wait-about'
import { choiceId, draftHoldsMenu, menuBehindDraft, menuHeldOnScreen, menuUpOnScreen, waitChoiceOfScreen, type MenuAct } from '../src/shared/wait-choice'

const shot = (name: string): string => readFileSync(path.join(__dirname, 'fixtures/wait-choice', `${name}.txt`), 'utf8')
const ASK = shot('claude-ask-over-draft')
const ASK_OPEN = shot('claude-ask-draft-stashed')
const MOMENT = shot('claude-ask-in-a-moment')
const BASH = shot('claude-bash-over-draft')
const RULE = '─'.repeat(60)
const HINT = '  ⏵⏵ bypass permissions on (shift+tab to cycle)'
const box = (words: string): string => ['⏺ picked Blue', '', RULE, `❯\u00a0${words}`, RULE, HINT].join('\n')

describe('the question is read behind the draft', () => {
  it('has its rows, and is the same menu once the draft is out of its way', () => {
    const behind = waitChoiceOfScreen(ASK)
    expect(behind).toMatchObject({ question: 'Which colour?', cursor: 0 })
    expect(behind?.options.map((o) => o.label)).toEqual(['Red', 'Blue', 'Type something else'])
    expect(choiceId(behind!)).toBe(choiceId(waitChoiceOfScreen(ASK_OPEN)!))
    expect(menuUpOnScreen(ASK)).toBe(true)
    // Keys would go into the box, so nothing may take it for a menu that holds them.
    expect(menuHeldOnScreen(ASK)).toBe(false)
  })

  it('is still up in the moment before it takes keys, its box empty already', () => {
    expect(MOMENT).toContain('You can answer in a moment')
    expect(menuUpOnScreen(MOMENT)).toBe(true)
    expect(menuHeldOnScreen(MOMENT)).toBe(false)
    expect(draftHoldsMenu(ASK)).toBe(true)
    expect(draftHoldsMenu(MOMENT)).toBe(false)
    expect(choiceId(waitChoiceOfScreen(MOMENT)!)).toBe(choiceId(waitChoiceOfScreen(ASK)!))
  })

  it('a permission too, with the command it is about', () => {
    const behind = waitChoiceOfScreen(BASH)
    const open = waitChoiceOfScreen(shot('claude-bash-draft-sent'))
    expect(behind?.question).toBe('Do you want to proceed?')
    expect(choiceId(behind!)).toBe(choiceId(open!))
    expect(briefId(behind?.about)).toBe(briefId(open?.about))
  })

  it('is not made of a reply that quotes those words', () => {
    for (const words of ['', 'and then?']) {
      expect(menuBehindDraft(['⏺ It says:', '  1. Yes', '  2. No', '  Send or clear your message to answer', '', RULE, `❯ ${words}`, RULE, HINT].join('\n'))).toBeNull()
    }
  })
})

describe('an answer to it', () => {
  function world(over: string, open: string) {
    let screen = over
    const did: string[] = []
    const answer = createMenuAnswerer({
      screen: async () => screen,
      send: (_id, keys, inMenu) => (did.push(`${inMenu ? 'menu' : 'box'}:${keys}`), true),
      draftAside: (_id, how) => (did.push(how), (screen = open), true),
      sleep: async () => undefined
    })
    const choice = waitChoiceOfScreen(over)!
    return { did, ask: (act: MenuAct) => answer('t1', { menu: choiceId(choice), brief: briefId(choice.about), act }) }
  }

  it('puts the draft aside first, then picks the row', async () => {
    const w = world(ASK, ASK_OPEN)
    expect(await w.ask({ kind: 'row', index: 1 })).toEqual({ ok: true })
    expect(w.did).toEqual(['stash', 'menu:2'])
  })

  it('only waits when the draft is out of the way already', async () => {
    let looks = 0
    const did: string[] = []
    const answer = createMenuAnswerer({
      screen: async () => ((looks += 1) < 4 ? MOMENT : ASK_OPEN),
      send: (_id, keys) => (did.push(keys), true),
      draftAside: () => (did.push('aside'), true),
      sleep: async () => undefined
    })
    expect(await answer('t1', { menu: choiceId(waitChoiceOfScreen(ASK)!), act: { kind: 'row', index: 1 } })).toEqual({ ok: true })
    expect(did).toEqual(['2'])
  })

  it('clears it when the words themselves are the answer', async () => {
    const w = world(ASK, ASK_OPEN)
    expect(await w.ask({ kind: 'words', text: 'green' })).toEqual({ ok: true })
    expect(w.did[0]).toBe('clear')
    expect(w.did).toContain('menu:green')
  })

  it('presses nothing when another question stands there afterwards', async () => {
    const w = world(ASK, ASK_OPEN.replaceAll('Which colour?', 'Delete it all?'))
    expect(await w.ask({ kind: 'row', index: 1 })).toEqual({ ok: false, reason: 'moved' })
    expect(w.did).toEqual(['stash'])
  })
})

describe('the draft put aside', () => {
  function world(draft = 'half a thought') {
    let screen: string | null = ASK_OPEN
    let counted = draft
    let presses = 0
    const due: Array<() => void> = []
    const drafts = new StashedDrafts({ screen: () => screen, draft: () => counted, press: () => ((presses += 1), true), after: (_ms, run) => void due.push(run) })
    drafts.add('t1')
    return {
      show: (next: string | null) => (screen = next),
      type: (next: string) => (counted = next),
      ticks: (n: number) => { for (let i = 0; i < n; i += 1) due.shift()?.() },
      presses: () => presses,
      waiting: () => due.length
    }
  }

  it('comes back when the question has gone, with one press', () => {
    const w = world()
    w.ticks(20)
    expect(w.presses()).toBe(0)
    w.show(box(''))
    w.ticks(5)
    expect(w.presses()).toBe(1)
    w.show(box('half a thought'))
    w.ticks(3)
    expect([w.presses(), w.waiting()]).toEqual([1, 0])
  })

  // On the installed 0.8.438 the draft was put back in that moment, and the answer never went in (12-29).
  it('is not given back in the moment before the question takes keys, nor over one frame without it', () => {
    const w = world()
    w.show(MOMENT)
    w.ticks(20)
    w.show(box(''))
    w.ticks(2)
    w.show(ASK_OPEN)
    w.ticks(20)
    expect([w.presses(), w.waiting()]).toEqual([0, 1])
  })

  it("waits past Claude's own hint in the box, and lets go once the person writes on", () => {
    const w = world()
    w.show(box('Press up to edit queued messages'))
    w.ticks(5)
    expect([w.presses(), w.waiting()]).toEqual([0, 1])
    w.type('something new')
    w.ticks(1)
    expect([w.presses(), w.waiting()]).toEqual([0, 0])
  })
})

class Session extends EventEmitter {
  readonly terminalId = 't1'
  readonly sessionName = 'cookrew_t1'
  readonly command = 'claude'
  screen = box('')
  full = ''
  at = Date.now()
  fullText = (): string => this.full
  viewportText = (): string => this.screen
  idleFor = (): number => Date.now() - this.at
  paint(screen: string): void {
    this.screen = screen
    this.full += `\n${screen}`
    this.at = Date.now()
    this.emit('data', screen)
    this.emit('parsed')
  }
}

describe('the card', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('waits on its person with the rows to press, though their draft is in the box', () => {
    const lease = new ProducerLease()
    const turns = new TurnTracker(async () => null, null, lease)
    const s = new Session()
    turns.track(s as unknown as PtySession, true)
    s.emit('input', 'pick a colour\r')
    s.paint('❯ pick a colour\n✽ Harmonizing… (4s · ↓ 15 tokens · esc to interrupt)')
    vi.advanceTimersByTime(3_000)
    s.emit('input', 'half a thought of the person')
    s.paint(ASK)
    s.full = ASK
    vi.advanceTimersByTime(3_000)
    const seen = turns.list().find((one) => one.terminalId === 't1')
    expect(seen).toMatchObject({ phase: 'waiting', pendingInput: 'half a thought of the person', waitChoice: { question: 'Which colour?' } })
    // Their Enter sends the draft; it answers nothing, and the box counts as empty again.
    s.emit('input', '\r')
    expect(turns.ownerComposing('t1')).toBe(false)
    turns.disposeAll()
  })
})
