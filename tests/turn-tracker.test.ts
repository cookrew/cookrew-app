import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AWAIT_FILE_GRACE_MS, TurnTracker } from '../src/main/turn-tracker'
import { TurnStore } from '../src/main/turn-store'
import { RECOVERED_PROMPT_LABEL } from '../src/shared/turn'
import { defaultProducerLease, ownerHolder } from '../src/main/producer-lease'
import type { PtySession } from '../src/main/pty'

/** Minimal PtySession stand-in: emits input/data, serves controllable text. */
class FakeSession extends EventEmitter {
  terminalId = 'term-1'
  command = ''
  full = ''
  idle = 0

  fullText(): string {
    return this.full
  }

  viewportText(): string {
    return this.full
  }

  idleFor(): number {
    return this.idle
  }
}

function makeTracker(): { tracker: TurnTracker; session: FakeSession } {
  const tracker = new TurnTracker(async () => null, null)
  const session = new FakeSession()
  tracker.track(session as unknown as PtySession, true)
  return { tracker, session }
}

function phaseOf(tracker: TurnTracker): string {
  return tracker.list()[0].phase
}

/** Drive a tracked turn to 'replied' via the quiescence poll (fake timers). */
async function completeTurn(tracker: TurnTracker, session: FakeSession): Promise<void> {
  session.emit('input', 'fix it\r')
  expect(phaseOf(tracker)).toBe('thinking')
  session.full = '⏺ done, all tests pass'
  session.idle = 99_999
  await vi.advanceTimersByTimeAsync(3000)
  expect(phaseOf(tracker)).toBe('replied')
}

describe('TurnTracker paste handling', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not start a turn on carriage returns inside a bracketed paste', () => {
    const { tracker, session } = makeTracker()
    session.emit('input', '\x1b[200~step one\rstep two\x1b[201~')
    expect(phaseOf(tracker)).toBe('idle')
    tracker.disposeAll()
  })

  it('starts the turn on the real Enter after a multi-chunk paste', () => {
    const { tracker, session } = makeTracker()
    session.emit('input', '\x1b[200~')
    session.emit('input', 'do the thing\r')
    session.emit('input', '\x1b[201~')
    expect(phaseOf(tracker)).toBe('idle')
    session.emit('input', '\r')
    const activity = tracker.list()[0]
    expect(activity.phase).toBe('thinking')
    expect(activity.prompt).toBe('do the thing')
    tracker.disposeAll()
  })
})

// Owner, 2026-12-23: a draft of several lines, edited in the app's prompt box
// while the agent worked, stood in the chat as a prompt for every edit. The box
// types the draft onto the agent's line, its line breaks as LF, and an edit
// takes back what follows it and types that again.
// See postmortem/2026-12-23-unsent-drafts-shown-as-sent-messages.md.
describe('TurnTracker drafts of several lines', () => {
  it('an edit of a draft is no prompt; the Enter sends it once, whole', () => {
    const { tracker, session } = makeTracker()
    session.emit('input', 'first task\r')
    const prompts: Array<string | null> = []
    tracker.on('activity', (a: { prompt: string | null }) => prompts.push(a.prompt))

    const tail = '，长按@\n2. 整理'
    session.emit('input', `1. 留言${tail}`)
    for (const word of ['聊天', '留言聊天']) {
      session.emit('input', `${'\x7f'.repeat(tail.length)}${word}${tail}`)
      expect(tracker.list()[0].prompt).toBe('first task')
    }
    const draft = `1. 留言聊天留言聊天${tail}`
    expect(tracker.list()[0].pendingInput).toBe(draft)

    session.emit('input', '\r')
    expect(tracker.list()[0].prompt).toBe(draft)
    expect(new Set(prompts.filter((p) => p !== 'first task'))).toEqual(new Set([draft]))
    tracker.disposeAll()
  })

  it('a draft of several lines leaves a resting agent at rest', () => {
    const { tracker, session } = makeTracker()
    session.emit('input', 'one\ntwo')
    expect(phaseOf(tracker)).toBe('idle')
    tracker.disposeAll()
  })
})

describe('TurnTracker self-healing', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('re-enters thinking when agent output arrives after a dangling Enter', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    await completeTurn(tracker, session)

    // Desync: Enter lands on an empty buffer (the phantom-turn scenario) —
    // no turn starts, but the agent then keeps streaming work output.
    session.emit('input', '\r')
    expect(phaseOf(tracker)).toBe('replied')
    session.emit('data', '⏺ Read(src/app.ts)')
    expect(phaseOf(tracker)).toBe('thinking')
    tracker.disposeAll()
  })

  // Owner, 2026-12-09: the prompt box types its draft onto the agent's line as
  // it is written; the TUI repaints old "⏺" lines around it, and an idle agent
  // read WORKING for seconds while the box had words in it.
  it('stays at rest while a draft sits in the box and the TUI repaints old entries', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    await completeTurn(tracker, session)

    for (const key of 'next step') {
      session.emit('input', key)
      session.emit('data', '⏺ done, all tests pass')
    }
    session.emit('input', '\x1b[200~ and a pasted line\x1b[201~')
    session.emit('data', '⏺ Bash(npm test)')
    expect(phaseOf(tracker)).toBe('replied')

    const fresh = makeTracker()
    fresh.session.emit('input', 'hello')
    fresh.session.emit('data', '⏺ I finished the refactor earlier.')
    expect(phaseOf(fresh.tracker)).toBe('idle')
    fresh.tracker.disposeAll()

    // Its Enter opens the turn with the whole draft.
    session.emit('input', '\r')
    expect(tracker.list()[0]).toMatchObject({ phase: 'thinking', prompt: 'next step and a pasted line' })
    tracker.disposeAll()
  })

  it('re-enters thinking on a live spinner while a draft sits in the box', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    await completeTurn(tracker, session)

    session.emit('input', 'queued follow-up')
    session.emit('data', '✶ Honking… (2s · ↓ 0.3k tokens)')
    expect(phaseOf(tracker)).toBe('thinking')
    tracker.disposeAll()
  })

  it('stays replied on trailing output when no input is pending', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    await completeTurn(tracker, session)

    session.emit('data', '✻ Baked for 1m 6s')
    expect(phaseOf(tracker)).toBe('replied')
    tracker.disposeAll()
  })

  it('stays replied on non-agent output even with pending input', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    await completeTurn(tracker, session)

    session.emit('input', '\r')
    session.emit('data', 'plain shell noise')
    expect(phaseOf(tracker)).toBe('replied')
    tracker.disposeAll()
  })

  // BUG 2 (Fresco): after a tmux reattach mid-turn, a fresh tracker never saw
  // the prompt — the live "esc to interrupt" spinner alone must re-enter
  // 'thinking' so the working agent cannot stay stuck on an idle card.
  it('enters thinking on a live spinner with no input history (reattach)', () => {
    const { tracker, session } = makeTracker()
    expect(phaseOf(tracker)).toBe('idle')
    session.emit('data', '✻ Cerebrating… (esc to interrupt · 34s · ↓ 2.1k tokens)')
    expect(phaseOf(tracker)).toBe('thinking')
    tracker.disposeAll()
  })

  // Codex first-turn: the ask has buffered the prompt (pasted, not yet
  // submitted) and Codex's boot screen has no "> prompt" echo, so the screen
  // recovery fails — fall back to the buffered input instead of recording
  // '(recovered turn)' with a boot-hallucinated title.
  it('recovers a first-turn prompt from the input buffer when no screen echo exists (Codex)', () => {
    const { tracker, session } = makeTracker()
    // The ask pastes the prompt; the submitting Enter has not arrived yet.
    const holder = ownerHolder()
    expect(defaultProducerLease().acquire('term-1', holder)).toBeTruthy()
    session.emit('input', '\x1b[200~Reply with exactly: CODEX-QA-ALPHA\x1b[201~')
    // Codex boot output is no turn: none runs before the Enter.
    session.full = 'OpenAI Codex v0.144.6\n⏺ booting'
    session.emit('data', '⏺ booting')
    expect(phaseOf(tracker)).toBe('idle')
    // A spinner before the Enter lands opens the turn, the buffered prompt its own.
    session.emit('data', '✻ Cerebrating… (esc to interrupt · 1s)')
    const activity = tracker.list()[0]
    expect(activity.phase).toBe('thinking')
    expect(activity.prompt).toBe('Reply with exactly: CODEX-QA-ALPHA')
    defaultProducerLease().release('term-1', holder)
    tracker.disposeAll()
  })

  // Owner, 2026-12-23: after an update's restart, the first words of the next
  // prompt stood in a working agent's chat beside the prompt itself.
  it('a draft in the box of a working agent just picked up is no prompt', () => {
    const { tracker, session } = makeTracker()
    const rule = '─'.repeat(60)
    const spinner = '· Razzmatazzing… (1h 8m 14s · ↓ 123.5k tokens)'
    const screen = (box: string): string => [spinner, rule, `❯\u00a0${box}`, rule, '  ⏵⏵ bypass permissions on'].join('\n')
    session.emit('input', '现在的消息')
    session.full = screen('现在的消息')
    session.emit('data', spinner)
    expect(tracker.list()[0]).toMatchObject({ phase: 'thinking', prompt: null, pendingInput: '现在的消息' })
    session.emit('input', '带时间吗\r')
    expect(tracker.list()[0].prompt).toBe('现在的消息带时间吗')
    tracker.disposeAll()
  })

  // Codex first-turn, the deterministic repro: a boot phantom whose boot
  // screen trips attention detection sits in 'waiting', so the real first ask
  // Enter was swallowed as a menu-answer (resume, no startTurn) → T1 stayed
  // promptless and recorded '(recovered turn)'. A promptless waiting phantom
  // must instead let the real prompt start the turn.
  it('starts the real first turn when a prompt is submitted onto a promptless waiting phantom (Codex)', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    // Boot output with a live spinner self-heals into a promptless phantom.
    session.full = '✻ Cerebrating… (esc to interrupt · 3s)'
    session.emit('data', '✻ Cerebrating… (esc to interrupt · 3s)')
    expect(phaseOf(tracker)).toBe('thinking')
    expect(tracker.list()[0].prompt).toBe(null)
    // The spinner clears and a boot menu line remains; quiescence → 'waiting'.
    session.full = 'OpenAI Codex v0.144.6\nDo you want to proceed?'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(5000)
    expect(phaseOf(tracker)).toBe('waiting')
    // The real ask arrives (paste + submitting Enter).
    session.emit('input', '\x1b[200~Reply with exactly: CODEX-QA-ALPHA\x1b[201~')
    session.emit('input', '\r')
    const activity = tracker.list()[0]
    expect(activity.phase).toBe('thinking')
    expect(activity.prompt).toBe('Reply with exactly: CODEX-QA-ALPHA')
    tracker.disposeAll()
  })

  it('stays idle on a transcript redraw without a live spinner', () => {
    const { tracker, session } = makeTracker()
    session.emit('data', '⏺ I finished the refactor earlier.\n✳ Baked for 1m 6s')
    expect(phaseOf(tracker)).toBe('idle')
    tracker.disposeAll()
  })

  // Slash commands (/rewind …) are UI actions the session file filters out, so
  // a scrape checkpoint here would break the 1:1 with the session list.
  it('does not mint a checkpoint for a typed slash command', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    session.emit('input', '/rewind\r')
    // A UI-only command opens no turn at all: no working face (status-commands.test.ts).
    expect(phaseOf(tracker)).toBe('idle')
    session.full = 'Rewind to which checkpoint?' // the /rewind dialog output
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)
    expect(phaseOf(tracker)).toBe('idle')
    expect(tracker.history('term-1')).toHaveLength(0)
    tracker.disposeAll()
  })

  it('still records a real prompt that merely contains a slash path', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    session.emit('input', '/tmp/x.ts fix the bug\r')
    session.full = '⏺ fixed'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)
    const history = tracker.history('term-1')
    expect(history).toHaveLength(1)
    expect(history[0].prompt).toBe('/tmp/x.ts fix the bug')
    tracker.disposeAll()
  })

  it('re-enters thinking from replied when a current-style live spinner reappears', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    await completeTurn(tracker, session)

    // BUG 4: premature quiescence marked the turn replied; the agent resumes
    // streaming with the modern spinner (no "esc to interrupt" in it).
    session.emit('data', '✶ Honking… (2s · ↓ 0.3k tokens)')
    expect(phaseOf(tracker)).toBe('thinking')
    tracker.disposeAll()
  })
})

describe('TurnTracker recovered turns (empty-prompt history bug)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  // Codex boot phantom: a fresh terminal's boot screen self-heals into a
  // promptless turn that finalizes BEFORE any ask (they arrive seconds later).
  // With no prompt AND no user input ever captured, it is boot noise — it must
  // be DISCARDED, not minted as a '(recovered turn)' checkpoint that shifts
  // every later index.
  it('discards a promptless boot phantom at finalize (no prompt, no input)', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    session.full = '✻ Cerebrating… (esc to interrupt · 34s · ↓ 2.1k tokens)'
    session.emit('data', '✻ Cerebrating… (esc to interrupt · 34s · ↓ 2.1k tokens)')
    expect(phaseOf(tracker)).toBe('thinking')
    expect(tracker.list()[0].prompt).toBe(null)

    // Spinner clears to boot output; quiescence finalizes — but no ask came.
    session.full = 'OpenAI Codex v0.144.6\nWelcome'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)
    // Discarded, so it rests: 'replied' would read as an unread reply.
    expect(phaseOf(tracker)).toBe('idle')
    expect(tracker.history('term-1')).toHaveLength(0)
    tracker.disposeAll()
  })

  // N10: a card waiting for a resend must tell a boot's spinner from the resend.
  it('says whether anyone asked for the turn in hand', () => {
    const { tracker, session } = makeTracker()
    session.full = '✻ Cerebrating… (esc to interrupt · 3s)'
    session.emit('data', '✻ Cerebrating… (esc to interrupt · 3s)')
    const phantom = tracker.list().find((a) => a.terminalId === 'term-1')
    expect(phantom).toMatchObject({ phase: 'thinking', asked: false })
    tracker.disposeAll()

    const asked = makeTracker()
    asked.session.emit('input', 'do the thing\r', 'owner')
    expect(asked.tracker.list().find((a) => a.terminalId === 'term-1')).toMatchObject({ phase: 'thinking', asked: true })
    asked.tracker.disposeAll()
  })

  // Regression (27fe569 → fixed): a first ask that merges into a boot phantom
  // was dropped because resumeThinking resets lastSubmitAt to 0, so the
  // input-seen state was lost by finalize and the turn looked like boot noise.
  // The sticky sawInputThisTurn flag survives the resume, so the turn records.
  it('records a turn whose input-seen state was reset by a later resume', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    // Boot phantom self-heals, quiesces, and is discarded as boot noise.
    session.full = '✻ Cerebrating… (esc to interrupt · 3s)'
    session.emit('data', '✻ Cerebrating… (esc to interrupt · 3s)')
    session.full = 'OpenAI Codex v0.145.0\nWelcome'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)
    expect(phaseOf(tracker)).toBe('idle')
    expect(tracker.history('term-1')).toHaveLength(0)

    // The ask arrives (input seen), then agent output triggers a resume that
    // zeroes lastSubmitAt — the exact state that used to look input-less.
    session.idle = 0
    session.emit('input', '\r')
    session.emit('data', '⏺ working')
    expect(phaseOf(tracker)).toBe('thinking')
    session.full += '\n⏺ done'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)
    expect(tracker.history('term-1')).toHaveLength(1)
    tracker.disposeAll()
  })

  it('keeps the synthetic label for a promptless turn that DID see input', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    session.emit('data', '✻ Cerebrating… (esc to interrupt · 34s · ↓ 2.1k tokens)')
    expect(phaseOf(tracker)).toBe('thinking')
    // A bare Enter (no capturable prompt text) still counts as user input, so
    // the turn is a real exchange recorded under the recovered label.
    session.emit('input', '\r')

    session.full = '⏺ finished the refactor'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)
    const history = tracker.history('term-1')
    expect(history).toHaveLength(1)
    expect(history[0].prompt).toBe(RECOVERED_PROMPT_LABEL)
    expect(history[0].reply).toContain('finished the refactor')
    tracker.disposeAll()
  })

  it('records nothing for a promptless turn that produced no visible reply', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    session.full = '✻ Cerebrating… (esc to interrupt · 34s)'
    session.emit('data', '✻ Cerebrating… (esc to interrupt · 34s)')
    expect(phaseOf(tracker)).toBe('thinking')

    // The "turn" ends with no output beyond the snapshot — tracker noise.
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)
    expect(phaseOf(tracker)).toBe('idle')
    expect(tracker.history('term-1')).toHaveLength(0)
    tracker.disposeAll()
  })

  it('recovers the real prompt from the transcript echo on self-heal', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    // Reattach mid-turn: the screen already shows the prompt echo the old
    // tracker instance saw typed, plus the live spinner.
    session.full = '> make it the app icon too\n\n✻ Cerebrating… (esc to interrupt · 3s)'
    session.emit('data', '✻ Cerebrating… (esc to interrupt · 3s)')
    expect(phaseOf(tracker)).toBe('thinking')
    expect(tracker.list()[0].prompt).toBe('make it the app icon too')

    session.full += '\n⏺ done, icon updated'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)
    const history = tracker.history('term-1')
    expect(history).toHaveLength(1)
    expect(history[0].prompt).toBe('make it the app icon too')
    tracker.disposeAll()
  })

  it('still records typed turns whose reply is empty', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    session.emit('input', 'do the thing\r')
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)
    expect(phaseOf(tracker)).toBe('replied')

    const history = tracker.history('term-1')
    expect(history).toHaveLength(1)
    expect(history[0].prompt).toBe('do the thing')
    tracker.disposeAll()
  })
})

describe('TurnTracker quiescence vs live spinner (BUG 4)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('holds the turn open through a >2.5s pause while the tail shows a live spinner', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    session.emit('input', 'do the migration\r')
    expect(phaseOf(tracker)).toBe('thinking')

    // Long tool call: output stalls well past quiescence, but the viewport
    // tail still shows the in-flight spinner.
    session.full = '⏺ Bash(npm run migrate)\n✶ Honking… (23m 20s · ↓ 24.5k tokens)'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(5000)
    expect(phaseOf(tracker)).toBe('thinking')

    // Turn actually finishes: completed status replaces the spinner.
    session.full = '⏺ Migration complete, 12 tables moved.\n✻ Brewed for 4m 15s'
    await vi.advanceTimersByTimeAsync(3000)
    expect(phaseOf(tracker)).toBe('replied')
    tracker.disposeAll()
  })

  it('still ends spinner-less turns on plain quiescence (shell-style agents)', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    session.emit('input', 'run the report\r')
    session.full = 'report written to out/report.csv'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)
    expect(phaseOf(tracker)).toBe('replied')
    tracker.disposeAll()
  })
})

// tmux repaints changed cells with cursor addressing, so a live spinner
// almost never arrives intact inside one data chunk — the self-heal must
// fall back to scanning the rendered screen (stuck-idle Conductor bug).
describe('TurnTracker self-heal under tmux cell repaints', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('heals from idle when the screen shows a live spinner but chunks are partial', () => {
    const { tracker, session } = makeTracker()
    session.full = '⏺ Bash(npm run migrate)\n✻ Marinating… (2m 45s · ↓ 774 tokens)'
    // A tmux cell repaint: cursor move plus the new spinner glyph only.
    session.emit('data', '\x1b[24;3H✽')
    expect(phaseOf(tracker)).toBe('thinking')
    tracker.disposeAll()
  })

  it('heals from replied the same way after premature quiescence', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    await completeTurn(tracker, session)

    session.full = '⏺ Bash(long job)\n✶ Honking… (12s · ↓ 1.1k tokens)'
    session.emit('data', '\x1b[24;3H✶')
    expect(phaseOf(tracker)).toBe('thinking')
    tracker.disposeAll()
  })

  it('stays idle on partial repaints when the screen shows no live spinner', () => {
    const { tracker, session } = makeTracker()
    session.full = '⏺ done\n✻ Brewed for 4m 15s\n❯ '
    session.emit('data', '\x1b[24;3H❯')
    expect(phaseOf(tracker)).toBe('idle')
    tracker.disposeAll()
  })
})

describe('TurnTracker acknowledge-on-view (seen)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('demotes replied to idle on seen, keeping prompt, reply and title', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    await completeTurn(tracker, session)

    tracker.seen('term-1')
    const activity = tracker.list()[0]
    expect(activity.phase).toBe('idle')
    expect(activity.prompt).toBe('fix it')
    expect(activity.reply).toContain('all tests pass')
    tracker.disposeAll()
  })

  it('emits an activity push when the demotion happens', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    await completeTurn(tracker, session)

    let pushed: string | null = null
    tracker.on('activity', (a: { phase: string }) => {
      pushed = a.phase
    })
    tracker.seen('term-1')
    expect(pushed).toBe('idle')
    tracker.disposeAll()
  })

  it('acknowledges the previous reply when the next real prompt starts Working', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const { tracker, session } = makeTracker()
    await completeTurn(tracker, session)
    const marks: (number | null)[] = []
    tracker.onMark = (_id, patch) => {
      if (patch.seenAt != null) marks.push(patch.seenAt)
    }
    expect(tracker.history('term-1').at(-1)?.seenAt).toBeUndefined()
    const seenAt = Date.now()
    session.emit('input', 'the next request\r')
    expect(phaseOf(tracker)).toBe('thinking')
    expect(tracker.history('term-1').at(-1)?.seenAt).toBe(seenAt)
    expect(marks).toEqual([seenAt])
    session.emit('input', 'one more instruction in the same round\r')
    expect(marks).toHaveLength(1)
    tracker.disposeAll()
  })

  it('is a no-op while thinking or waiting — a view must not end a live turn', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    session.emit('input', 'do the thing\r')
    expect(phaseOf(tracker)).toBe('thinking')
    tracker.seen('term-1')
    expect(phaseOf(tracker)).toBe('thinking')

    // Park the turn on 'waiting' (question menu) — seen must not answer it.
    session.full = 'Do you want to proceed? (y/n)'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)
    expect(phaseOf(tracker)).toBe('waiting')
    tracker.seen('term-1')
    expect(phaseOf(tracker)).toBe('waiting')
    tracker.disposeAll()
  })

  it('is a no-op on idle terminals and unknown ids', () => {
    const { tracker } = makeTracker()
    tracker.seen('term-1')
    expect(phaseOf(tracker)).toBe('idle')
    expect(() => tracker.seen('no-such-terminal')).not.toThrow()
    tracker.disposeAll()
  })
})

describe('TurnTracker restart restore (last exchange + unread state)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function makePersistentPair(): {
    dir: string
    boot: () => { tracker: TurnTracker; session: FakeSession }
  } {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-turns-')), 'turns')
    return {
      dir,
      boot: () => {
        const tracker = new TurnTracker(async () => null, new TurnStore(dir))
        const session = new FakeSession()
        tracker.track(session as unknown as PtySession, true)
        return { tracker, session }
      }
    }
  }

  it('restores the last exchange as unread TURN COMPLETE after a restart', async () => {
    vi.useFakeTimers()
    const { boot } = makePersistentPair()
    const first = boot()
    await completeTurn(first.tracker, first.session)
    first.tracker.flushHistories()
    first.tracker.disposeAll()

    vi.useRealTimers()
    const second = boot()
    const activity = second.tracker.list()[0]
    expect(activity.phase).toBe('replied')
    expect(activity.prompt).toBe('fix it')
    expect(activity.reply).toContain('all tests pass')
    second.tracker.disposeAll()
  })

  it('restores as READY (idle) when the turn was seen before the restart', async () => {
    vi.useFakeTimers()
    const { boot } = makePersistentPair()
    const first = boot()
    await completeTurn(first.tracker, first.session)
    first.tracker.seen('term-1')
    first.tracker.flushHistories()
    first.tracker.disposeAll()

    vi.useRealTimers()
    const second = boot()
    const activity = second.tracker.list()[0]
    expect(activity.phase).toBe('idle')
    expect(activity.prompt).toBe('fix it')
    expect(activity.reply).toContain('all tests pass')
    second.tracker.disposeAll()
  })

  it('leaves terminals with no history blank and idle', () => {
    const { boot } = makePersistentPair()
    const { tracker } = boot()
    const activity = tracker.list()[0]
    expect(activity.phase).toBe('idle')
    expect(activity.prompt).toBeNull()
    tracker.disposeAll()
  })
})

describe('TurnTracker pending input + paste binding (DEFECT 2)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('never starts a turn from pasted-but-unsubmitted text, even chunk-split', () => {
    const { tracker, session } = makeTracker()
    session.emit('input', '\x1b[200')
    session.emit('input', '~/tmp/screenshot.png \x1b[201')
    session.emit('input', '~')
    expect(phaseOf(tracker)).toBe('idle')
    expect(tracker.list()[0].pendingInput).toContain('/tmp/screenshot.png')
    tracker.disposeAll()
  })

  it('binds the prompt on the REAL submit, pairing paste with the typed ask', () => {
    const { tracker, session } = makeTracker()
    session.emit('input', '\x1b[200')
    session.emit('input', '~/tmp/screenshot.png \x1b[201~')
    session.emit('input', 'describe this\r')
    const activity = tracker.list()[0]
    expect(activity.phase).toBe('thinking')
    expect(activity.prompt).toBe('/tmp/screenshot.png describe this')
    expect(activity.pendingInput).toBeNull()
    tracker.disposeAll()
  })

  it('exposes typed-but-unsent input as pendingInput, cleared on submit', () => {
    const { tracker, session } = makeTracker()
    session.emit('input', 'hello wor')
    expect(tracker.list()[0].pendingInput).toBe('hello wor')
    session.emit('input', 'ld\r')
    const activity = tracker.list()[0]
    expect(activity.pendingInput).toBeNull()
    expect(activity.prompt).toBe('hello world')
    tracker.disposeAll()
  })

  it('pushes a throttled activity update while typing (no submit)', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    let pending: string | null = null
    tracker.on('activity', (a: { pendingInput: string | null }) => {
      pending = a.pendingInput
    })
    session.emit('input', 'draft…')
    await vi.advanceTimersByTimeAsync(400)
    expect(pending).toBe('draft…')
    tracker.disposeAll()
  })
})

describe('checkpoint scrollback mapping (scrollLine, checkpoint-ux item 2)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('records each checkpoint start line from the snapshot at startTurn', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    // First checkpoint starts on an empty buffer → line 0.
    session.emit('input', 'first ask\r')
    expect(tracker.list()[0].turnStartLine).toBe(0)
    session.full = '> first ask\n⏺ done one\n'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)
    expect(phaseOf(tracker)).toBe('replied')

    // Second checkpoint starts below the two existing scrollback lines.
    session.idle = 0
    session.emit('input', 'second ask\r')
    expect(tracker.list()[0].turnStartLine).toBe(2)
    session.full = '> first ask\n⏺ done one\n> second ask\n⏺ done two'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)

    const history = tracker.history('term-1')
    expect(history[0].scrollLine).toBe(0)
    expect(history[1].scrollLine).toBe(2)
    tracker.disposeAll()
  })

  it('exposes turnStartLine only while a turn is live', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    expect(tracker.list()[0].turnStartLine).toBeNull() // idle
    await completeTurn(tracker, session)
    expect(tracker.list()[0].turnStartLine).toBeNull() // replied → not live
    tracker.disposeAll()
  })

  it('carries scrollLine across a session reconcile by matching prompt', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    await completeTurn(tracker, session) // prompt 'fix it', scrollLine 0
    tracker.replaceHistory('term-1', [
      {
        index: 1,
        prompt: 'fix it',
        reply: 'done, all tests pass',
        uuid: 'u1',
        startedAt: 1,
        endedAt: 2
      }
    ])
    const history = tracker.history('term-1')
    expect(history[0].uuid).toBe('u1')
    expect(history[0].scrollLine).toBe(0)
    tracker.disposeAll()
  })
})

describe('activity.scrollRow/scrollBase (scroll→step, checkpoint-ux item 2)', () => {
  type PaneStub = { paneScrollState: () => { scrollRow: number | null; historySize: number | null } }

  it('reflects the pane scroll state when the session reports one', () => {
    const { tracker, session } = makeTracker()
    ;(session as unknown as PaneStub).paneScrollState = () => ({ scrollRow: 42, historySize: 900 })
    expect(tracker.list()[0].scrollRow).toBe(42)
    expect(tracker.list()[0].scrollBase).toBe(900)
    ;(session as unknown as PaneStub).paneScrollState = () => ({ scrollRow: null, historySize: 900 })
    expect(tracker.list()[0].scrollRow).toBeNull()
    tracker.disposeAll()
  })

  it('is null for sessions without scroll reporting (fakes, no tmux)', () => {
    const { tracker } = makeTracker()
    expect(tracker.list()[0].scrollRow).toBeNull()
    expect(tracker.list()[0].scrollBase).toBeNull()
    tracker.disposeAll()
  })
})

describe('monotonic checkpoint anchor (Magpie E2 HIGH 1: degenerate scrollLine)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('records tmux history_size as scrollLine when available (not the visible screen)', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    // Under tmux the headless screen saturates at pane rows — the anchor
    // must come from the session's monotonic scroll anchor instead.
    let history = 120
    ;(session as unknown as { scrollAnchor: () => number | null }).scrollAnchor = () => history
    session.emit('input', 'first ask\r')
    session.full = 'screen'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)

    history = 155
    session.idle = 0
    session.emit('input', 'second ask\r')
    session.full = 'screen more'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)

    const records = tracker.history('term-1')
    expect(records[0].scrollLine).toBe(120)
    expect(records[1].scrollLine).toBe(155) // monotonic, not clamped to rows
    tracker.disposeAll()
  })
})

describe('scrollLine on session-derived records (Magpie E2 gap: reconcile race)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('stamps the in-flight record from the live turn when the reconcile beats the scrape', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    await completeTurn(tracker, session) // turn 1 'fix it', buffer now 1 line

    // Turn 2 starts (start line 1); Claude writes the prompt entry to the
    // session file IMMEDIATELY, so the reconcile fires before quiescence
    // ever appends the scraped record that would carry scrollLine.
    session.idle = 0
    session.emit('input', 'second ask\r')
    expect(phaseOf(tracker)).toBe('thinking')
    tracker.replaceHistory('term-1', [
      { index: 1, prompt: 'fix it', reply: 'done, all tests pass', uuid: 'u1', startedAt: 1, endedAt: 2 },
      { index: 2, prompt: 'second ask', reply: '', uuid: 'u2', startedAt: Date.now(), endedAt: Date.now() }
    ])

    const history = tracker.history('term-1')
    expect(history[1].uuid).toBe('u2')
    expect(history[1].scrollLine).toBe(1) // stamped from the live turn
    expect(history[0].scrollLine).toBe(0) // prior carryover untouched

    // Survives the NEXT reconcile via the normal uuid carryover.
    tracker.replaceHistory('term-1', [
      { index: 1, prompt: 'fix it', reply: 'done, all tests pass', uuid: 'u1', startedAt: 1, endedAt: 2 },
      { index: 2, prompt: 'second ask', reply: 'done two', uuid: 'u2', startedAt: 5, endedAt: 6 }
    ])
    expect(tracker.history('term-1')[1].scrollLine).toBe(1)
    tracker.disposeAll()
  })

  it('does not stamp when the newest reconciled record is NOT the live turn', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    await completeTurn(tracker, session)
    session.idle = 0
    session.emit('input', 'second ask\r')
    // Reconcile from a write that predates the in-flight prompt: its last
    // record is the PREVIOUS turn — must not inherit turn 2's start line.
    tracker.replaceHistory('term-1', [
      { index: 1, prompt: 'fix it', reply: 'done, all tests pass', uuid: 'u1', startedAt: 1, endedAt: 2 }
    ])
    expect(tracker.history('term-1')[0].scrollLine).toBe(0) // carryover, not a stamp of 1
    tracker.disposeAll()
  })
})

describe('activity.tailLines (live-tail clip signal, unified-scroll item 1)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reports the tail boundary once a turn settles, null mid-turn', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    session.emit('input', 'do it\r')
    session.full = '⏺ working…'
    expect(tracker.list()[0].tailLines).toBeNull() // thinking → no clip

    session.full = '⏺ done, all tests pass\n✻ Worked for 12s\n> '
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)
    expect(phaseOf(tracker)).toBe('replied')
    expect(tracker.list()[0].tailLines).toBe(2) // completion line + input line
    tracker.disposeAll()
  })

  it('is null when the idle buffer has no completion line', () => {
    const { tracker, session } = makeTracker()
    session.full = 'plain boot output'
    expect(tracker.list()[0].tailLines).toBeNull()
    tracker.disposeAll()
  })
})

// REFACTOR STEP 4 (checkpoint-as-identity): for a harness whose durable
// history comes from its session file, the tracker keeps the LIVE turn and
// stops being a second writer of history. The switch is per terminal and is
// thrown by SessionTurnSync only after a reconcile has actually landed — not
// by the harness declaring turns: 'file' — because between spawn and the
// first session-file write there is a window where the file cannot record
// anything yet. In that window the scrape is the only writer there is.
describe('TurnTracker history source (step 4: narrow the scrape)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('defaults to scraping — an unconfigured terminal records as it always did', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    await completeTurn(tracker, session)
    expect(tracker.history('term-1')).toHaveLength(1)
    tracker.disposeAll()
  })

  it('BOOT WINDOW: a file harness still scrapes until its session file reconciles', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    // Spawned, session file not written yet — SessionTurnSync has not marked
    // it 'file'. If this ever records nothing, an agent silently loses the
    // turns it took before its session file appeared.
    await completeTurn(tracker, session)
    expect(tracker.history('term-1')).toHaveLength(1)
    expect(tracker.history('term-1')[0].prompt).toBe('fix it')
    tracker.disposeAll()
  })

  it('stops appending once the session file is the record', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    // The reconcile landed: history now comes from the file.
    tracker.replaceHistory('term-1', [
      { index: 1, prompt: 'an earlier ask', reply: 'from the file', uuid: 'u1', startedAt: 1, endedAt: 2 }
    ])
    tracker.setHistorySource('term-1', 'file')

    // A DIFFERENT prompt on purpose. With a matching one, a scrape record
    // would be swallowed by dedupePhantomEchoes (uuid-less echo beside its
    // uuid original) and this test would pass whether or not the append was
    // actually suppressed — it would assert nothing.
    session.emit('input', 'a brand new ask\r')
    session.full = '⏺ done'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)
    expect(phaseOf(tracker)).toBe('replied')

    const history = tracker.history('term-1')
    expect(history).toHaveLength(1) // no scrape record minted beside it
    expect(history[0].reply).toBe('from the file')
    tracker.disposeAll()
  })

  it('keeps the live turn for a file-backed terminal — phase, prompt, pending input', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    tracker.setHistorySource('term-1', 'file')

    session.emit('input', 'run the migration\r')
    expect(phaseOf(tracker)).toBe('thinking')
    expect(tracker.list()[0].prompt).toBe('run the migration')

    session.full = '⏺ Bash(npm run migrate)\n✻ Marinating… (2m 45s · ↓ 774 tokens)'
    session.emit('data', '✻ Marinating…')
    expect(tracker.list()[0].glance).not.toBeNull()

    // Spinner gone (the turn really ended) — otherwise isLiveStatus holds it.
    session.full = '⏺ Bash(npm run migrate)\n⏺ migration applied'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(3000)
    expect(phaseOf(tracker)).toBe('replied')
    expect(tracker.list()[0].reply).not.toBeNull()
    tracker.disposeAll()
  })

  // Titles are the regression this guards, not suppression: a same-prompt turn
  // converges either way (dedupePhantomEchoes drops the echo and hands its
  // title to the original), so this pins that the final Sous pass still LANDS
  // when the tracker no longer owns the record it would have titled.
  it('still titles the turn when the record belongs to the session file', async () => {
    vi.useFakeTimers()
    const tracker = new TurnTracker(async () => 'Fixing it', null)
    const session = new FakeSession()
    tracker.track(session as unknown as PtySession, true)
    // The session file already carries this turn (Claude writes the prompt
    // entry the moment the turn starts), untitled.
    tracker.replaceHistory('term-1', [
      { index: 1, prompt: 'fix it', reply: '', uuid: 'u1', startedAt: 1, endedAt: 2 }
    ])
    tracker.setHistorySource('term-1', 'file')

    await completeTurn(tracker, session)
    await vi.advanceTimersByTimeAsync(10)
    const history = tracker.history('term-1')
    expect(history).toHaveLength(1)
    expect(history[0].title).toBe('Fixing it')
    tracker.disposeAll()
  })

  it('resumes scraping when the terminal is put back on the scrape path (rebind)', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    tracker.setHistorySource('term-1', 'file')
    // Rebind to a fresh session file: SessionTurnSync drops it back to
    // 'scrape' until the NEW file parses, so the window is covered again.
    tracker.setHistorySource('term-1', 'scrape')

    await completeTurn(tracker, session)
    expect(tracker.history('term-1')).toHaveLength(1)
    tracker.disposeAll()
  })

  /**
   * T4: a file-backed terminal's read marker is a MARK, not a ledger field.
   *
   * This test used to assert the seen-at back out of ~/.cookrew/turns. There
   * is no writer there for a file-backed card any more — the record is derived
   * from a transcript the stream reads — so the acknowledge goes where the
   * design puts it: an append to the marks ledger, keyed by the identity the
   * stream assigns. The ledger file stays untouched, and that is asserted too,
   * because "stopped writing it" is the whole claim of this phase.
   */
  it('records the read marker as a MARK, and writes nothing to the old ledger', async () => {
    vi.useFakeTimers()
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-filebacked-')), 'turns')
    const store = new TurnStore(dir)
    const tracker = new TurnTracker(async () => null, store)
    const marks: { terminalId: string; patch: Record<string, unknown> }[] = []
    tracker.onMark = (terminalId, patch) => {
      marks.push({ terminalId, patch: { ...patch } })
    }
    const session = new FakeSession()
    tracker.track(session as unknown as PtySession, true)
    tracker.replaceHistory('term-1', [
      { index: 1, prompt: 'fix it', reply: 'r', uuid: 'u1', startedAt: 1, endedAt: 2 }
    ])
    tracker.setHistorySource('term-1', 'file')

    await completeTurn(tracker, session)
    tracker.seen('term-1')
    tracker.flushHistories()

    const seenMarks = marks.filter((mark) => mark.patch.seenAt !== undefined)
    expect(seenMarks).toHaveLength(1)
    expect(seenMarks[0].terminalId).toBe('term-1')
    expect(seenMarks[0].patch.identity).toBe('u1')
    expect(seenMarks[0].patch.seenAt).toBeTypeOf('number')
    // The old ledger was never written: nothing derived from a transcript is
    // copied beside it any more.
    expect(existsSync(path.join(dir, 'term-1.jsonl'))).toBe(false)
    // …and the tracker's own history still carries the marker for the live UI.
    expect(tracker.history('term-1').at(-1)?.seenAt).toBeTypeOf('number')
    tracker.disposeAll()
  })

  /**
   * Owner 12-11: after a reinstall every Chat reply came back unread. The
   * phone acknowledges the exact checkpoint it displayed; the mark must be
   * written before memory moves, and an older reply's read must never demote
   * the newer reply the tracker is resting on.
   */
  it('acknowledges one exact finished checkpoint, only once its mark is written', async () => {
    vi.useFakeTimers()
    const tracker = new TurnTracker(async () => null, null)
    const marks: { identity: string; seenAt: number }[] = []
    let durable = false
    tracker.onMark = (_terminalId, patch) => {
      if (!durable) return false
      marks.push({ identity: String(patch.identity), seenAt: Number(patch.seenAt) })
      return true
    }
    tracker.replaceHistory('term-1', [
      { index: 1, prompt: 'first', reply: 'r1', uuid: 'u1', startedAt: 1, endedAt: 2, final: true },
      { index: 2, prompt: 'second', reply: 'r2', uuid: 'u2', startedAt: 3, endedAt: 4, final: true }
    ])
    // A failing sink leaves both the ledger and memory as they were.
    expect(tracker.markCheckpointSeen('term-1', 'u1', 50)).toBe(false)
    expect(tracker.history('term-1')[0].seenAt).toBeUndefined()
    expect(marks).toHaveLength(0)
    durable = true
    expect(tracker.markCheckpointSeen('term-1', 'u1', 60)).toBe(true)
    expect(marks).toEqual([{ identity: 'u1', seenAt: 60 }])
    expect(tracker.history('term-1')[0].seenAt).toBe(60)
    expect(tracker.history('term-1')[1].seenAt).toBeUndefined()
    tracker.disposeAll()
  })

  it('a SCRAPE-source terminal still persists its history — its only record', async () => {
    vi.useFakeTimers()
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-scrape-')), 'turns')
    const store = new TurnStore(dir)
    const tracker = new TurnTracker(async () => null, store)
    const session = new FakeSession()
    tracker.track(session as unknown as PtySession, true)
    // No setHistorySource call: 'scrape' is the default, and the default is
    // what a harness with no session file stays on.

    await completeTurn(tracker, session)
    expect(new TurnStore(dir).load('term-1')).toHaveLength(1)
    tracker.disposeAll()
  })

  // Owner 12-10 "重启后，agent运行状态，回复都不对了": a fresh Claude agent's hooks ran
  // before its transcript existed, the scrape saved "✻ Moseying…" as its reply, and every
  // restart rested the card on that line as DONE. The window is scraped, never saved.
  it('AWAITING a session file: scraped live, nothing written to the ledger', async () => {
    vi.useFakeTimers()
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-awaiting-')), 'turns')
    const store = new TurnStore(dir)
    const tracker = new TurnTracker(async () => null, store)
    const session = new FakeSession()
    tracker.track(session as unknown as PtySession, true)
    tracker.setHistorySource('term-1', 'awaiting')

    await completeTurn(tracker, session)
    expect(tracker.history('term-1')).toHaveLength(1) // the live card still has it
    expect(existsSync(path.join(dir, 'term-1.jsonl'))).toBe(false)
    expect(new TurnStore(dir).load('term-1')).toHaveLength(0) // a restart reads nothing stale
    tracker.disposeAll()
  })

  it('a file that never comes: past the grace the scrape is saved again', async () => {
    vi.useFakeTimers()
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-awaiting-late-')), 'turns')
    const store = new TurnStore(dir)
    const tracker = new TurnTracker(async () => null, store)
    const session = new FakeSession()
    tracker.track(session as unknown as PtySession, true)
    tracker.setHistorySource('term-1', 'awaiting')
    vi.advanceTimersByTime(AWAIT_FILE_GRACE_MS)

    await completeTurn(tracker, session)
    expect(new TurnStore(dir).load('term-1')).toHaveLength(1)
    tracker.disposeAll()
  })
})

// Owner 12-11, a fresh dsh card's screenshot: the words were typed before the
// host opened its session, the host queued them and printed its own
// "  queued: …" line, and the quiet screen rested the card on DONE with that
// line as the reply — three seconds in, for a prompt that had not run. The
// host runs it when it is ready; the turn stays open until then.
describe('TurnTracker hosted queue echo', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function hosted(): { tracker: TurnTracker; session: FakeSession } {
    const tracker = new TurnTracker(async () => null, null)
    const session = new FakeSession()
    session.command = 'cookrew-acp dsh'
    tracker.track(session as unknown as PtySession, true)
    return { tracker, session }
  }

  it('keeps the turn open on the host’s own queued line', async () => {
    vi.useFakeTimers()
    const { tracker, session } = hosted()
    session.emit('input', 'what is this?\r')
    expect(phaseOf(tracker)).toBe('thinking')

    session.full = '  queued: what is this?'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(10_000)
    expect(phaseOf(tracker)).toBe('thinking')
    expect(tracker.list()[0].reply).toBeNull()

    // The host started it: an ordinary reply still ends the turn.
    session.full = '  queued: what is this?\n❯ what is this?\nThis is the agent card.'
    await vi.advanceTimersByTimeAsync(3000)
    expect(phaseOf(tracker)).toBe('replied')
    expect(tracker.list()[0].reply).toContain('This is the agent card.')
    tracker.disposeAll()
  })

  it('does not hold a plain shell that happens to print the line', async () => {
    vi.useFakeTimers()
    const { tracker, session } = hosted()
    session.command = './run-tests.sh'
    session.emit('input', 'what is this?\r')
    session.full = '  queued: what is this?'
    session.idle = 99_999
    await vi.advanceTimersByTimeAsync(10_000)
    expect(phaseOf(tracker)).toBe('replied')
    tracker.disposeAll()
  })
})
