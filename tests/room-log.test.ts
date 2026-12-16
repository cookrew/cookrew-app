import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RoomLog, deliveryOf } from '../src/main/room-log'
import { roomPrompt } from '../src/main/room-prompt'
import { cmdRoom, type SocketServerDeps } from '../src/main/socket-server'
import { chatPrompt, searchRoom, unreadFor, type RoomEntry } from '../src/shared/room-log'

const dirs: string[] = []
function log(cap?: { entries: number; chars: number }): RoomLog {
  const dir = mkdtempSync(path.join(tmpdir(), 'room-log-'))
  dirs.push(dir)
  let t = 1_700_000_000_000
  return new RoomLog(dir, () => (t += 60_000), cap)
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const you = { name: 'You' }
const wv = { name: 'Webview Dev', terminalId: 't-wv' }
const np = { name: 'Native Phone', terminalId: 't-np' }

describe('the room: only an @ reaches an agent, with what it has not seen', () => {
  it('an @ is the people\'s chat since its last @, a line a message, and the @ last — nothing else', () => {
    const room = log()
    room.append('w1', { kind: 'say', from: you, text: '先把手机端的 roles 条放在这周。' })
    const first = room.mention('w1', you, [np], '@Native Phone 手机端 roles 条').given[0]
    expect(first.prompt).toBe('You: 先把手机端的 roles 条放在这周。\nYou: @Native Phone 手机端 roles 条')

    room.append('w1', { kind: 'reply', from: np, text: 'roles 条能横滑了。' })
    room.append('w1', { kind: 'reply', from: wv, text: '登录罐子跨 Mac 了。' })
    room.append('w1', { kind: 'say', from: you, text: '登录先只做 Mac。' })
    room.mention('w1', you, [wv], '@Webview Dev 卡片保持登录')
    const second = room.mention('w1', you, [np], '@Native Phone 顺便看看登录')
    // Agents' replies (its own and others') are not in it: only what people said after its last @.
    expect(second.given[0].prompt).toBe('You: 登录先只做 Mac。\nYou: @Native Phone 顺便看看登录')
    expect(second.given[0].prompt).not.toMatch(/\[room|context|#\d/)
    expect(room.cursorOf('w1', np.terminalId)).toBe(second.entry.id)
  })

  it('caps the block at the newest entries and says how many older ones it left for search', () => {
    const room = log({ entries: 3, chars: 100_000 })
    for (let i = 1; i <= 8; i++) room.append('w1', { kind: 'say', from: you, text: `note ${i}` })
    const m = room.mention('w1', you, [wv], 'go').given[0]
    expect(m.window.shown.map((e) => e.text)).toEqual(['note 6', 'note 7', 'note 8'])
    expect(m.window.older).toBe(5)
    expect(m.prompt).toBe('You: note 6\nYou: note 7\nYou: note 8\nYou: go')
  })

  it('no unread, no block: the words go as they are', () => {
    const room = log()
    expect(room.mention('w1', you, [wv], 'hello').given[0].prompt).toBe('hello')
  })

  it('keeps the room on disk: entries and cursors survive a new store', () => {
    const room = log()
    room.append('w1', { kind: 'say', from: you, text: 'a' })
    room.mention('w1', you, [wv], 'b')
    const again = new RoomLog((room as unknown as { dir: string }).dir)
    expect(again.entries('w1').map((e) => e.text)).toEqual(['a', 'b'])
    expect(again.cursorOf('w1', wv.terminalId)).toBe(2)
  })

  it('one @ of several agents is one entry; each gets its own unread, from its own cursor', () => {
    const room = log()
    room.append('w1', { kind: 'say', from: you, text: 'a' })
    room.mention('w1', you, [wv], 'first') // wv has read 'a'
    room.append('w1', { kind: 'say', from: you, text: 'b' })
    const both = room.mention('w1', you, [wv, np, wv], 'both of you')
    expect(both.entry.to?.map((p) => p.name)).toEqual(['Webview Dev', 'Native Phone'])
    expect(both.given.map((g) => g.window.shown.map((e) => e.text))).toEqual([['b'], ['a', 'b']]) // 'first' was Webview Dev's alone
    expect(both.given[0].prompt).toBe('You: b\nYou: both of you')
    expect(room.entries('w1').filter((e) => e.kind === 'mention')).toHaveLength(2)
  })

  it('an agent that joins later gets only what was said after it joined', () => {
    const room = log()
    room.append('w1', { kind: 'say', from: you, text: 'before it came' })
    room.join('w1', np.terminalId)
    room.join('w1', np.terminalId) // a restart keeps its place
    room.append('w1', { kind: 'say', from: you, text: 'after it came' })
    expect(room.mention('w1', you, [np], 'go').given[0].prompt).toBe('You: after it came\nYou: go')
    room.join('w1', wv.terminalId)
    room.mention('w1', you, [wv], 'first')
    room.join('w1', wv.terminalId) // already reading: its cursor stays on its last @
    expect(room.cursorOf('w1', wv.terminalId)).toBe(4)
  })

  it('an @ never brings what was said to other agents: only the room talk and what was said to it', () => {
    const room = log()
    room.join('w1', np.terminalId)
    room.append('w1', { kind: 'say', from: you, text: '还是有一堆bug' })
    room.mention('w1', you, [wv], '@Webview Dev 手机这一屏乱')
    room.mention('w1', you, [wv], '@Webview Dev 再看看截图')
    const got = room.mention('w1', you, [np], '@Native Phone 你来处理一下').given[0]
    expect(got.prompt).toBe('You: 还是有一堆bug\nYou: @Native Phone 你来处理一下')
  })

  it('refuses a workspace id that is not a plain token', () => {
    expect(() => log().append('../x', { kind: 'say', from: you, text: 'a' })).toThrow('Not a workspace id')
  })
})

describe('the block, the bubble and the search', () => {
  const entries: RoomEntry[] = [
    { id: 1, at: 0, kind: 'say', from: you, text: '登录先只做 Mac' },
    { id: 2, at: 0, kind: 'reply', from: wv, text: '登录罐子跨 Mac 了' },
    { id: 3, at: 0, kind: 'say', from: you, text: 'roles 条这周' }
  ]
  it('an agent\'s ask is its line; agents\' words are never in the window', () => {
    const w = unreadFor(entries, 't-np', 0, 99)
    expect(w.shown.map((e) => e.id)).toEqual([1, 3])
    expect(chatPrompt(w, wv, '看一下')).toBe('You: 登录先只做 Mac\nYou: roles 条这周\nWebview Dev: 看一下')
    expect(chatPrompt({ shown: [], older: 0 }, wv, '看一下')).toBe('看一下')
  })
  it('search: every word, any case, newest first, by sender', () => {
    expect(searchRoom(entries, { query: '登录' }).map((e) => e.id)).toEqual([2, 1])
    expect(searchRoom(entries, { query: '登录 MAC', from: 'you' }).map((e) => e.id)).toEqual([1])
  })
})

describe('cookrew room', () => {
  const deps = (room: RoomLog): SocketServerDeps =>
    ({ roomLog: room, store: { ownerOf: () => 'w1', focusedId: 'w1' } }) as unknown as SocketServerDeps
  const req = (args: string[], flags: Record<string, string | boolean> = {}) =>
    ({ command: 'room', args, flags }) as unknown as Parameters<typeof cmdRoom>[0]

  it('say, read and search the room from a plain shell', () => {
    const room = log()
    expect(cmdRoom(req(['say', '先只做', 'Mac']), deps(room))).toBe('#1 said in the room')
    room.append('w1', { kind: 'reply', from: wv, text: '登录罐子跨 Mac 了' })
    expect(cmdRoom(req(['read'], { last: '1' }), deps(room))).toMatch(/^#2 \d\d:\d\d Webview Dev: 登录罐子跨 Mac 了$/)
    expect(cmdRoom(req(['search', 'mac']), deps(room)).split('\n')).toHaveLength(2)
    expect(cmdRoom(req(['search', 'nothing-here']), deps(room))).toBe('No messages in the room match.')
    expect(() => cmdRoom(req(['nope']), deps(room))).toThrow('Usage: cookrew room')
  })

  // Owner 12-16: 「特殊说明我们在所谓的 skill 和 CLI 命令里面去体现」 — one line at launch, the rest in `cookrew room --help`.
  it('every agent is pointed at the CLI in one short line; the explanation is the CLI’s', () => {
    const text = roomPrompt()
    expect(text.split('\n')).toHaveLength(1)
    expect(text.length).toBeLessThanOrEqual(200)
    expect(text).toContain('cookrew room --help')
    const help = cmdRoom(req([], { help: true }), deps(log()))
    expect(cmdRoom(req(['help']), deps(log()))).toBe(help)
    expect(help).toContain('cookrew room search')
    expect(help).toContain('that last line is your task')
    expect(help).toContain('Other agents\' replies')
    // An agent that posts its answer with room say answers twice (owner 12-16: 这好奇怪).
    expect(help).toContain('it goes into the room by itself')
    expect(help).toContain('Do not post your answer')
  })
})

describe('deliveryOf (owner 12-16, L250: how a person\'s @ fared)', () => {
  const at = 1_000_000
  const mention = (id: number, when: number, tids: string[]): RoomEntry => ({
    id, at: when, kind: 'mention', from: { name: 'You' }, to: tids.map((t) => ({ name: t, terminalId: t })), text: '@x hi'
  })
  const none = { linked: () => undefined, firstFor: () => undefined, lookup: () => undefined }

  it('is sending until a dispatch is known', () => {
    const e = mention(1, at, ['a'])
    expect(deliveryOf([e], e, none)).toEqual([{ terminalId: 'a', state: 'sending' }])
  })

  it('reads the linked dispatch, and why it failed', () => {
    const e = mention(1, at, ['a', 'b'])
    const states: Record<string, { state: string; error?: string }> = { da: { state: 'running' }, db: { state: 'interrupted', error: 'app quit' } }
    const got = deliveryOf([e], e, { ...none, linked: (k) => ({ '1:a': 'da', '1:b': 'db' })[k], lookup: (id) => states[id] })
    expect(got).toEqual([{ terminalId: 'a', state: 'running' }, { terminalId: 'b', state: 'interrupted', error: 'app quit' }])
  })

  it('after a restart finds the first dispatch to the agent before its next @', () => {
    const e = mention(1, at, ['a'])
    const next = mention(2, at + 60_000, ['a'])
    let asked: [number, number] = [0, 0]
    deliveryOf([e, next], e, { ...none, firstFor: (_id, from, to) => ((asked = [from, to]), 'd'), lookup: () => ({ state: 'done' }) })
    expect(asked).toEqual([at - 1000, at + 60_000])
  })
})
