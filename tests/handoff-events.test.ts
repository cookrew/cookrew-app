import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createArtifactHandoffs } from '../src/main/artifact-handoffs'
import { createHandoffBook } from '../src/main/browser-handoff'
import { EventLog } from '../src/main/event-log'
import { createHandoffEvents, HANDOFF_ENDED, HANDOFF_STARTED } from '../src/main/handoff-events'

const card = {
  cardId: 'card', cardName: 'Review copy', workspaceId: 'workspace',
  agentId: 'agent-id', agentName: 'Writer', reason: 'private message not for the event log'
}

let dir: string
let clock: number
let fire: () => void
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'handoff-events-'))
  clock = 1000
  fire = () => { throw new Error('No timer armed') }
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const now = () => clock
const setTimer = (fn: () => void) => {
  fire = fn
  return { cancel: () => {} }
}
function harness() {
  const file = path.join(dir, 'events.jsonl')
  const reopen = () => new EventLog(file)
  const audit = createHandoffEvents({ log: reopen(), workspaceName: () => 'Studio', now })
  const browser = createHandoffBook({
    newId: () => 'browser-1', now, setTimer,
    opened: audit.opened,
    closed: ({ handoff, outcome, by }) => audit.browserClosed(handoff, outcome, by)
  })
  const artifact = () => createArtifactHandoffs({
    file: path.join(dir, 'handoffs.json'), newId: () => 'artifact-1', now, setTimer,
    opened: audit.opened, closed: audit.artifactClosed
  })
  const rows = () => reopen().query({ types: [HANDOFF_STARTED, HANDOFF_ENDED] })
    .map((row) => ({ ...row, details: JSON.parse(row.details ?? '{}') as Record<string, unknown> }))
  return { audit, browser, artifact, rows }
}

describe('handoff lifecycle audit', () => {
  it.each([
    ['done', 'returned'], ['declined', 'declined'], ['timeout', 'timeout'], ['shutdown', 'cancelled'], ['card', 'cancelled']
  ] as const)('records a browser handoff ending as %s', async (end, outcome) => {
    const { browser, rows } = harness()
    const waiting = browser.begin(card)
    expect(rows()).toEqual([expect.objectContaining({ type: HANDOFF_STARTED, timestamp: 1000, details: {
      kind: 'browser', handoffId: 'browser-1', agentId: card.agentId, agentName: card.agentName
    } })])
    clock += 250
    if (end === 'timeout') fire()
    else if (end === 'shutdown') browser.shutdown()
    else if (end === 'card') browser.cardGone(card.cardId)
    else browser.finish(card.cardId, end, 'phone')
    const close = await waiting
    expect(rows()).toHaveLength(2)
    expect(rows()[1]).toMatchObject({
      type: HANDOFF_ENDED, entityId: card.cardId, workspaceName: 'Studio', timestamp: clock, durationMs: 250,
      details: { handoffId: 'browser-1', kind: 'browser', outcome, by: close.by }
    })
    browser.shutdown()
    expect(rows()).toHaveLength(2)
    await expect(browser.begin(card)).rejects.toMatchObject({ exitCode: 5 })
  })

  it('records browser restart cancellation once but preserves an artifact wait and its version', () => {
    const { audit, browser, artifact, rows } = harness()
    void browser.begin(card)
    artifact().open({ ...card, artifactId: 'a_review', version: 3 })
    clock += 850
    audit.recoverBrowser()
    audit.recoverBrowser()
    expect(rows()).toHaveLength(3)
    expect(rows()[2]).toMatchObject({
      type: HANDOFF_ENDED, details: { handoffId: 'browser-1', outcome: 'cancelled', by: 'restart' }
    })
    expect(rows()[2].durationMs).toBeUndefined()
    expect(artifact().finish(card.cardId, 'done', 'desktop')).toBe(true)
    expect(rows()[3]).toMatchObject({
      type: HANDOFF_ENDED, details: { artifactId: 'a_review', version: 3, handoffId: 'artifact-1', outcome: 'returned', by: 'desktop' }
    })
    expect(JSON.stringify(rows())).not.toContain(card.reason)
  })
})
