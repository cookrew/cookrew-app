// THE PERSON'S SIDE OF AN ARTIFACT (main/artifact-desk.ts): threads written by
// the person start nothing; "Ask to read" hands a waiting handoff back, else
// sends the publishing agent one fixed line that never carries the feedback.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createArtifactBook, type ArtifactBook } from '../src/main/artifact-book'
import { createArtifactDesk, type ArtifactDesk } from '../src/main/artifact-desk'
import { createArtifactHandoffs, type ArtifactHandoffs } from '../src/main/artifact-handoffs'

let root: string
let book: ArtifactBook
let handoffs: ArtifactHandoffs
let desk: ArtifactDesk
let told: Array<{ agentId: string; text: string }>
let shown: number[]
let artifactId: string

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'artifact-desk-'))
  book = createArtifactBook({ dir: path.join(root, 'artifacts'), fileStore: path.join(root, 'files') })
  handoffs = createArtifactHandoffs({ file: path.join(root, 'handoffs.json'), opened: () => {}, closed: () => {} })
  told = []
  shown = []
  desk = createArtifactDesk({
    book,
    handoffs,
    person: () => 'drej',
    showVersion: (_record, n) => shown.push(n),
    tellAgent: async (agentId, text) => { told.push({ agentId, text }); return true },
    agentNamed: () => null
  })
  const v1 = await book.publish({ title: 'Login copy', kind: 'html', name: 'login.html', bytes: Buffer.from('<p>1</p>'), by: 'Atlas', byId: 't-atlas', workspaceId: 'w1' })
  await book.publish({ title: 'Login copy', kind: 'html', name: 'login.html', bytes: Buffer.from('<p>2</p>'), by: 'Atlas', byId: 't-atlas', workspaceId: 'w1', artifactId: v1.meta.id })
  book.setCard(v1.meta.id, 'card-1')
  artifactId = v1.meta.id
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('the artifact desk', () => {
  it('reads the versions with their open threads, newest by default for a comment', () => {
    desk.comment('card-1', { body: 'Whole thing is long' })
    desk.comment('card-1', { version: 1, anchor: { kind: 'text', quote: '1' }, body: 'Was better' })
    const detail = desk.detail('card-1')!
    expect(detail).toMatchObject({ artifactId, title: 'Login copy', head: 2, agent: 'Atlas', handoff: null })
    expect(detail.versions.map((v) => [v.n, v.open])).toEqual([[1, 1], [2, 1]])
    expect(detail.versions[0].url.startsWith('file://')).toBe(true)
    expect(detail.threads.map((t) => t.posts[0].author)).toEqual(['drej', 'drej'])
    expect(told).toEqual([])
  })

  it('replies and resolves as the person', () => {
    const thread = desk.comment('card-1', { body: 'Hm' })
    expect(desk.reply(thread.id, 'more').posts).toHaveLength(2)
    expect(desk.resolve(thread.id, true).status).toBe('resolved')
    expect(desk.resolve(thread.id, false).status).toBe('open')
  })

  it('refuses an empty comment and a bad place', () => {
    expect(() => desk.comment('card-1', { body: ' ' })).toThrow(/Write something/)
    expect(() => desk.comment('card-1', { body: 'x', anchor: { kind: 'text', quote: '' } })).toThrow(/not a place/)
    expect(desk.detail('card-x')).toBeNull()
  })

  it('shows another version, and refuses one that is not there', () => {
    desk.view('card-1', 1)
    expect(shown).toEqual([1])
    expect(() => desk.view('card-1', 9)).toThrow(/no version 9/)
  })

  it('hands a waiting handoff back rather than sending anything', async () => {
    const h = handoffs.open({ artifactId, version: 2, cardId: 'card-1', cardName: 'Login copy', workspaceId: 'w1', agentId: 't-atlas', agentName: 'Atlas', reason: 'Look' })
    expect(await desk.askRead('card-1', 'desktop')).toEqual({ how: 'handed-back' })
    expect(handoffs.get(h.id)).toMatchObject({ state: 'returned', by: 'desktop' })
    expect(told).toEqual([])
  })

  it('else asks the publishing agent in one line that does not carry the feedback', async () => {
    desk.comment('card-1', { body: 'SECRET WORDS here' })
    expect(await desk.askRead('card-1', 'desktop')).toEqual({ how: 'asked' })
    expect(told).toHaveLength(1)
    expect(told[0].agentId).toBe('t-atlas')
    expect(told[0].text).toContain(artifactId)
    expect(told[0].text).toContain('1 open comment')
    expect(told[0].text).toContain('feedback_list')
    expect(told[0].text).not.toContain('SECRET')
  })
})
