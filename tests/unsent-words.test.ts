// A person's words and their Enter reach a busy agent in one read: Claude takes the burst
// for a paste, the Enter becomes a line break, and the words stay in its box. The daemon saw
// the Enter go and called the box empty, so the next dispatch was pasted behind the words and
// both went as one prompt (2026-12-25). Screens below are a real agent's, words replaced.

import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { DispatchService, neverTyped, type DispatchDeps } from '../src/main/dispatch'
import { claudeBoxEmpty, claudeBoxText } from '../src/main/harness-input'
import { ProducerLease } from '../src/main/producer-lease'
import type { PtySession } from '../src/main/pty'
import { TurnTracker } from '../src/main/turn-tracker'
import { enterBecameBreak, sentWordsInBox, type SentWords } from '../src/main/unsent-words'

const RULE = '─'.repeat(60)
const HINT = '  ⏵⏵ bypass permissions on (shift+tab to cycle)'
const screenOf = (box: string[], above: string[] = []): string =>
  ['⏺ ready', '', '✻ Worked for 1s · done 5:32 PM', ...above, '', RULE, ...box, RULE, HINT].join('\n')

const SENT = 'please look at the second page of the report and say what is missing there'
const STUCK = screenOf(['❯\u00a0please look at the second page of the report and say what', '  is missing there', ''])
const EMPTY = screenOf(['❯\u00a0'])
const said = (words: string): SentWords => ({ words, open: false })

class FakeSession extends EventEmitter {
  readonly terminalId = 'agent-1'
  readonly sessionName = 'cookrew_agent-1'
  readonly command = 'claude'
  fullText = (): string => ''
  viewportText = (): string => ''
  idleFor = (): number => 0
}

/** The person types and presses Enter; then a dispatch comes, the pane showing `screen`. */
async function dispatchAfterSend(screen: string): Promise<{ prompts: number; service: DispatchService }> {
  const lease = new ProducerLease()
  const tracker = new TurnTracker(async () => null, null, lease)
  const session = new FakeSession()
  tracker.track(session as unknown as PtySession, true)
  session.emit('input', SENT)
  session.emit('input', '\r')
  let prompts = 0
  const deps: DispatchDeps = {
    resolveAgent: () => ({ name: 'Forge', workspaceId: 'ws-1' }),
    sessionNameFor: (id) => `cookrew_${id}`,
    sessionExists: () => true,
    capture: () => screen,
    submitAgent: async () => {
      prompts += 1
      return 'submitted'
    },
    noteDispatch: () => true,
    beginWork: () => true,
    endWork: () => undefined,
    persist: () => true,
    newId: () => 'dsp-1',
    now: () => 1_700_000_000_000,
    lease,
    ownerComposing: (id) => tracker.ownerComposing(id),
    ownerWordsLeft: (id, seen) => tracker.ownerWordsLeft(id, seen)
  }
  const service = new DispatchService(deps)
  expect((await service.dispatch('agent-1', { text: 'the brief' })).status).toBe(202)
  await service.settled('dsp-1')
  tracker.disposeAll()
  return { prompts, service }
}

describe('a dispatch and words whose Enter never took', () => {
  it('is not pasted behind them, and may be sent again', async () => {
    const { prompts, service } = await dispatchAfterSend(STUCK)
    expect(prompts).toBe(0)
    expect(neverTyped(service.get('dsp-1')!)).toBe(true)
  })

  it('goes in once the box has let them go', async () => {
    expect((await dispatchAfterSend(EMPTY)).prompts).toBe(1)
  })
})

describe('sentWordsInBox', () => {
  it('finds the words wrapped, in part, or beside a picture', () => {
    expect(sentWordsInBox(STUCK, said(SENT))).toBe(true)
    expect(sentWordsInBox(screenOf(['❯\u00a0report and say what', '  is missing there']), said(SENT))).toBe(true)
    expect(sentWordsInBox(screenOf(['❯\u00a0look here [Image #1]']), said('look here "/tmp/shot.png"'))).toBe(true)
  })

  it('is no for an empty box, other words, and a screen with no box', () => {
    expect(sentWordsInBox(EMPTY, said(SENT))).toBe(false)
    expect(sentWordsInBox(screenOf(['❯\u00a0Try "write a test for it"']), said(SENT))).toBe(false)
    expect(sentWordsInBox(`$ ${SENT}`, said(SENT))).toBe(false)
  })

  it('is no when the words went and the box only offers them again', () => {
    const offered = screenOf(['❯\u00a0go on'], ['❯ go on', '⏺ Done.'])
    expect(sentWordsInBox(offered, said('go on'))).toBe(false)
  })
})

describe('enterBecameBreak', () => {
  it('is yes only for exactly those words over one empty row', () => {
    expect(enterBecameBreak(STUCK, said(SENT))).toBe(true)
    // The same words sent before and answered: the empty row still tells.
    const again = screenOf(['❯\u00a0go on', ''], ['❯ go on', '⏺ Done.'])
    expect(enterBecameBreak(again, said('go on'))).toBe(true)
    expect(sentWordsInBox(again, said('go on'))).toBe(true)
  })

  it('is no when the Enter was not read yet, or anything else stands there', () => {
    expect(enterBecameBreak(screenOf(['❯\u00a0go on']), said('go on'))).toBe(false)
    expect(enterBecameBreak(screenOf(['❯\u00a0go on', '', '']), said('go on'))).toBe(false)
    expect(enterBecameBreak(screenOf(['❯\u00a0go on then', '']), said('go on'))).toBe(false)
    expect(enterBecameBreak(screenOf(['❯\u00a0on', '']), said('go on'))).toBe(false)
    expect(enterBecameBreak(EMPTY, said('go on'))).toBe(false)
    expect(enterBecameBreak(screenOf(['❯\u00a0go on', '']), { words: 'go on', open: true })).toBe(false)
  })
})

describe("Claude's box", () => {
  it('is read between its rules', () => {
    expect(claudeBoxText(EMPTY)).toBe('')
    expect(claudeBoxEmpty(EMPTY)).toBe(true)
    expect(claudeBoxEmpty(STUCK)).toBe(false)
    expect(claudeBoxText('$ ls')).toBeNull()
  })
})
