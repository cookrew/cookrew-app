// Owner 12-08: 「把TODO从BOARD View里面分离出来，把agents分不同状态显示到note.cookrew.dev中…
// agents信息不丢」. The TODO sheet lists its workspace's crew by state, with what the
// Board's agent rows carried, from the daemon (note-crew.ts) through the Note host,
// which pushes the crew to an open page when it changed (note-site/server.mjs).
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createLocalNoteServer, type NoteAgent } from '../note-site/server.mjs'
import { NOTE_TEXT_MAX, noteCrew, noteState, oneLine } from '../src/main/note-crew'
import type { TerminalNodeData } from '../src/shared/model'
import type { TerminalActivity } from '../src/shared/turn'

const card = (patch: Partial<TerminalNodeData>): TerminalNodeData => ({
  kind: 'terminal', id: 't1', name: 'Atlas', preset: 'Claude Code', command: 'claude', cwd: '/tmp', orch: false, role: null,
  position: { x: 0, y: 0 }, size: { width: 1, height: 1 }, ...patch
})
const activity = (patch: Partial<TerminalActivity>): TerminalActivity => ({ terminalId: 't1', agent: true, phase: 'idle', turnCount: 0, glance: null, reply: null, ...patch }) as TerminalActivity

describe('the crew the sheet shows', () => {
  it('says each agent by state: only one at rest is offline without a mirror, as after a restart', () => {
    expect(noteState(activity({ phase: 'waiting' }), true)).toBe('waiting')
    expect(noteState(activity({ phase: 'thinking' }), true)).toBe('working')
    expect(noteState(activity({ phase: 'replied' }), true)).toBe('replied')
    expect(noteState(undefined, true)).toBe('idle')
    expect(noteState(activity({ phase: 'thinking' }), false)).toBe('working')
    expect(noteState(activity({ phase: 'waiting' }), false)).toBe('waiting')
    expect(noteState(activity({ phase: 'replied' }), false)).toBe('replied')
    expect(noteState(activity({ phase: 'idle' }), false)).toBe('offline')
    expect(noteState(undefined, false)).toBe('offline')
  })

  it("keeps what the Board's rows carried: harness, ORCH, role, turns, since, latest output, what it waits on", () => {
    const acts = new Map<string, TerminalActivity>([
      ['a', activity({ terminalId: 'a', phase: 'thinking', turnCount: 7, glance: { status: 'Reading src/main.ts', tools: ['Bash npm test'], message: 'ok' } })],
      ['b', activity({ terminalId: 'b', phase: 'waiting', turnCount: 2, waitChoice: { kind: 'yn', question: 'Run   the\nmigration?', sub: null, options: [], cursor: null } as never })]
    ])
    const crew = noteCrew(
      [card({ id: 'a', name: 'Atlas: lead', orch: true, role: 'Feature owner' }), card({ id: 'b', name: 'Finch', preset: 'Codex' }), card({ id: 's', name: 'Shell', preset: 'Shell', command: '' })],
      { workspace: 'Release Room', activity: (id) => acts.get(id), live: () => true, since: (id) => (id === 'a' ? 1000 : null) }
    )
    expect(crew).toEqual<NoteAgent[]>([
      { name: 'Atlas lead', state: 'working', harness: 'Claude Code', role: 'Feature owner', orch: true, workspace: 'Release Room', turns: 7, since: 1000, tail: 'Reading src/main.ts', ask: null },
      { name: 'Finch', state: 'waiting', harness: 'Codex', role: null, orch: false, workspace: 'Release Room', turns: 2, since: null, tail: null, ask: 'Run the migration?' }
    ])
  })

  it('says one short line, and nothing for an offline pane', () => {
    expect(oneLine('a'.repeat(400))?.length).toBe(NOTE_TEXT_MAX)
    expect(oneLine('  \n ')).toBeNull()
    const [off] = noteCrew([card({})], { workspace: 'W', activity: () => activity({ phase: 'idle', glance: { status: 'x', tools: [], message: 'y' } }), live: () => false, since: () => null })
    expect(off).toMatchObject({ state: 'offline', tail: null, ask: null })
  })

  it("the Note host carries the crew in the sheet's state, and pushes the crew alone, not the sheet, when only it changed", async () => {
    let crew: NoteAgent[] = [{ name: 'Atlas', state: 'working', harness: 'Claude Code', role: null, orch: false, workspace: 'Team', turns: 1, since: 1, tail: null, ask: null }]
    const server = createLocalNoteServer({ data: mkdtempSync(path.join(tmpdir(), 'note-crew-')), agents: (doc) => (doc === 'team' ? crew : []) })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const abort = new AbortController()
    try {
      expect((await (await fetch(`${at}/api/d/team`)).json()).agents).toEqual(crew)
      const res = await fetch(`${at}/api/d/team/stream`, { signal: abort.signal })
      const reader = res.body!.getReader()
      type Frame = { event: string; state: { agents: NoteAgent[]; lines?: unknown[] } }
      let buf = ''
      const next = async (): Promise<Frame> => {
        for (;;) {
          const i = buf.indexOf('\n\n')
          if (i >= 0) {
            const block = buf.slice(0, i)
            buf = buf.slice(i + 2)
            const event = /^event: (.*)$/m.exec(block)?.[1] ?? 'message'
            const data = /^data: (.*)$/m.exec(block)?.[1]
            if (event === 'skin' || data === undefined) continue
            return { event, state: JSON.parse(data) }
          }
          const { value } = await reader.read()
          buf += new TextDecoder().decode(value)
        }
      }
      const first = await next()
      expect(first).toMatchObject({ event: 'message', state: { lines: [], agents: [{ state: 'working' }] } })
      crew = [{ ...crew[0], state: 'waiting', ask: 'Approve?' }]
      let told = await next()
      while (told.state.agents[0].state === 'working') told = await next()
      expect(told).toEqual({ event: 'crew', state: { agents: crew } })
      // An op on the sheet still sends the whole of it, crew and all.
      await fetch(`${at}/api/d/team/op`, { method: 'POST', body: JSON.stringify({ input: 'new', value: 'Ann: a line' }) })
      expect(await next()).toMatchObject({ event: 'message', state: { rev: 1, agents: crew } })
    } finally {
      abort.abort()
      server.close()
    }
  }, 10_000)
})

describe('the sheet page', () => {
  const page = readFileSync(path.join(__dirname, '../note-site/page.html'), 'utf8')
  it('tells Cookrew it draws its own cursors, and has its crew beside the lines', () => {
    expect(page).toContain('<meta name="cookrew-cursors" content="page">')
    expect(page).toMatch(/id="crew"[\s\S]*id="sheet"[\s\S]*id="cursors"/)
  })
})

// Owner 12-09: 「12版主题都适配，加载时根据cookrew当前风格选择coboard风格」. The Note host names the
// account's skin on <html data-skin> and inlines the twelve palettes (not a linked sheet: the app's
// web view must be sure of what it loads); coboard wears the same palette Cookrew does.
describe('coboard wears Cookrew s skin', () => {
  const skins = ['ink', 'broadsheet', 'phosphor', 'neon', 'blueprint', 'sakura', 'shanshui', 'celadon', 'dunhuang', 'dusk', 'aurora', 'obsidian']
  it('has a palette for each of the twelve, and a token block per skin', () => {
    const css = readFileSync(path.join(__dirname, '../note-site/theme-skins.css'), 'utf8')
    for (const id of skins.filter((s) => s !== 'ink')) expect(css, id).toContain(`html[data-skin="${id}"]`)
    expect(css).toContain('--paper:')
    expect(css).not.toContain('[data-skin="ink"]') // Paper is the page's own base
  })
  it('names the account\'s skin on the page and inlines the palettes', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'coboard-skin-'))
    writeFileSync(path.join(home, 'skin.json'), JSON.stringify({ skin: 'shanshui' }))
    const before = process.env.COOKREW_HOME
    process.env.COOKREW_HOME = home
    const server = createLocalNoteServer({ data: mkdtempSync(path.join(tmpdir(), 'coboard-skin-data-')) })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const html = await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/d/team`)).text()
      expect(html).toContain('<html lang="en" data-skin="shanshui">')
      expect(html).toContain('html[data-skin="shanshui"]')
      expect(html).toContain('--paper:#121413')
      expect(html).toContain('<h1>coboard</h1>')
    } finally {
      server.close()
      if (before === undefined) delete process.env.COOKREW_HOME
      else process.env.COOKREW_HOME = before
    }
  }, 10_000)
  it('falls back to Paper for a skin it does not know', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'coboard-skin-'))
    writeFileSync(path.join(home, 'skin.json'), JSON.stringify({ skin: 'nope' }))
    const before = process.env.COOKREW_HOME
    process.env.COOKREW_HOME = home
    const server = createLocalNoteServer({ data: mkdtempSync(path.join(tmpdir(), 'coboard-skin-data-')) })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const html = await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/d/team`)).text()
      expect(html).toContain('data-skin="ink"')
    } finally {
      server.close()
      if (before === undefined) delete process.env.COOKREW_HOME
      else process.env.COOKREW_HOME = before
    }
  }, 10_000)
})

// Owner 12-09: 「没有跟随宿主皮肤切换变化」. The app writes skin.json; an open sheet hears it and repaints.
describe('a skin picked in Cookrew reaches the sheet at once', () => {
  it('sends the skin on the stream when it changes, and the page listens', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'coboard-live-skin-'))
    writeFileSync(path.join(home, 'skin.json'), JSON.stringify({ skin: 'ink' }))
    const before = process.env.COOKREW_HOME
    process.env.COOKREW_HOME = home
    const server = createLocalNoteServer({ data: mkdtempSync(path.join(tmpdir(), 'coboard-live-data-')) })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const abort = new AbortController()
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/d/team/stream`, { signal: abort.signal })
      const reader = res.body!.getReader()
      let buf = ''
      const nextEvent = async (name: string): Promise<string | null> => {
        for (;;) {
          const blocks = buf.split('\n\n')
          for (let i = 0; i < blocks.length - 1; i++) {
            const m = new RegExp(`^event: ${name}\\ndata: (.*)$`, 'm').exec(blocks[i])
            if (m) {
              buf = blocks.slice(i + 1).join('\n\n')
              return JSON.parse(m[1])
            }
          }
          buf = blocks[blocks.length - 1]
          const { value } = await reader.read()
          buf += new TextDecoder().decode(value)
        }
      }
      expect(await nextEvent('skin')).toBe('ink')
      writeFileSync(path.join(home, 'skin.json'), JSON.stringify({ skin: 'blueprint' }))
      expect(await nextEvent('skin')).toBe('blueprint')
      const page = readFileSync(path.join(__dirname, '../note-site/page.html'), 'utf8')
      expect(page).toContain("addEventListener('skin'")
    } finally {
      abort.abort()
      server.close()
      if (before === undefined) delete process.env.COOKREW_HOME
      else process.env.COOKREW_HOME = before
    }
  }, 20_000)
})
