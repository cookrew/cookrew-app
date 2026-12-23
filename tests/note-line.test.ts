import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createNoteLine, lineWords, STANDING_MAX, WORDS_MAX, type LineEvent } from '../src/main/note-line'
import { handleNoteLine } from '../src/main/note-line-routes'
import type { MomentNote } from '../src/main/notifier'

const reply = (agentId: string, workspaceId = 'w1'): MomentNote => ({ kind: 'reply', agentId, name: 'Atlas', workspaceId, workspaceName: 'Site' })
const note = (itemId: string, asks?: { agent: string; reason: string }): MomentNote => ({
  kind: 'artifact', itemId, itemKind: 'note', made: true, title: 'Plan', workspaceId: 'w1', workspaceName: 'Site', ...(asks ? { asks } : {})
})
const line = (now: () => number = () => 1000) => createNoteLine({ served: (id) => id === 'served', now })

describe('the phone app\'s line of notifications', () => {
  it('says a reply with its first words, and its end', () => {
    const l = line()
    const heard: LineEvent[] = []
    l.on((e) => heard.push(e))
    l.tell(reply('a1'), '## Done\n\nThe **page** is live at [cookrew](https://cookrew.dev).')
    l.settle('agent:a1')
    l.settle('item:none')
    expect(heard).toHaveLength(2)
    expect(heard[0]).toMatchObject({ kind: 'note', note: { tag: 'agent:a1', title: 'Atlas replied', place: 'Site', text: 'Done The page is live at cookrew.', quiet: false } })
    expect(heard[1]).toEqual({ kind: 'clear', tag: 'agent:a1' })
    expect(l.standing()).toEqual([])
    // A phone may still show it from before this app started again.
    l.settle('agent:a1')
    expect(heard).toHaveLength(3)
  })

  it('stands one per agent, each later than the last even within a millisecond', () => {
    const l = line()
    l.tell(reply('a1'), 'one')
    l.tell(reply('a2'), 'two')
    l.tell(reply('a1'), 'three')
    expect(l.standing().map((n) => [n.agentId, n.text, n.at])).toEqual([['a2', 'two', 1001], ['a1', 'three', 1002]])
  })

  it('tells an artifact once and quietly, unless an agent asks for it', () => {
    const l = line()
    l.tell(note('i1'))
    l.tell(note('i1'))
    expect(l.standing()).toMatchObject([{ tag: 'item:i1', quiet: true, at: 1000 }])
    l.tell(note('i1', { agent: 'Atlas', reason: 'sign in' }))
    expect(l.standing()).toMatchObject([{ title: 'Atlas needs you: sign in', quiet: false }])
  })

  it('leaves out a served workspace and another machine, takes a workspace down whole, and holds no more than its most', () => {
    const l = line()
    l.tell(reply('a1', 'served'))
    l.tell({ ...reply('a1'), machine: { id: 'm2', name: 'Studio' } } as MomentNote)
    expect(l.standing()).toEqual([])
    for (let i = 0; i < STANDING_MAX + 5; i++) l.tell(reply(`a${i}`))
    expect(l.standing()).toHaveLength(STANDING_MAX)
    l.settleWorkspace('w1')
    expect(l.standing()).toEqual([])
  })

  it('clips long words by characters', () => {
    expect([...lineWords('😀'.repeat(WORDS_MAX + 9))]).toHaveLength(WORDS_MAX)
    expect(lineWords(null)).toBe('')
  })
})

describe('GET /api/notes/stream', () => {
  const servers: http.Server[] = []
  afterEach(() => {
    for (const s of servers.splice(0)) {
      s.closeAllConnections()
      s.close()
    }
  })
  const serve = async (l: ReturnType<typeof line>, owner: boolean): Promise<string> => {
    const server = http.createServer((req, res) => handleNoteLine(req, res, { line: l, owner, beatMs: 20 }))
    servers.push(server)
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  }

  it('opens with what stands, then each note, each end and a beat', async () => {
    const l = line()
    l.tell(reply('a1'), 'first')
    const res = await fetch(await serve(l, true))
    const reader = res.body!.getReader()
    let text = ''
    const until = async (what: string): Promise<void> => {
      while (!text.includes(what)) text += Buffer.from((await reader.read()).value ?? []).toString()
    }
    await until('event: standing')
    expect(text).toContain(l.boot)
    expect(text).toContain('first')
    l.tell(reply('a2'), 'second')
    l.settle('agent:a1')
    await until('event: clear\ndata: {"tag":"agent:a1"}')
    expect(text).toContain('event: note')
    await until('event: beat')
    await reader.cancel()
  })

  it('is the owner\'s alone', async () => {
    expect((await fetch(await serve(line(), false))).status).toBe(403)
  })
})
