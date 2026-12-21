// THE ARTIFACT TOOLS (main/artifact-tools.ts): what an agent's MCP calls do,
// against a real book and a host that records the cards it was asked to show.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ArtifactError, createArtifactBook, type ArtifactBook } from '../src/main/artifact-book'
import { ARTIFACT_TOOLS, nameFor, runArtifactTool, toolError, type ArtifactCaller, type ArtifactHost } from '../src/main/artifact-tools'
import { withCookrewMcp } from '../src/main/route/cookrew-mcp'

let root: string
let book: ArtifactBook
let shown: Array<{ id: string; version: number }>
let host: ArtifactHost

const atlas: ArtifactCaller = { id: 't-atlas', name: 'Atlas', workspaceId: 'w1', workspaceName: 'Work', harness: 'claude' }
const other: ArtifactCaller = { ...atlas, id: 't-mira', name: 'Mira', workspaceId: 'w2' }
const deps = { readFile: (f: string) => readFileSync(f), now: () => 42 }
const run = (caller: ArtifactCaller, name: string, input: Record<string, unknown> = {}) => runArtifactTool(host, caller, name, input, deps)

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'artifact-tools-'))
  book = createArtifactBook({ dir: path.join(root, 'artifacts'), fileStore: path.join(root, 'files') })
  shown = []
  host = {
    book,
    readable: (_caller, file) => {
      if (!file.startsWith(root)) throw new ArtifactError('refused', 'outside')
      return file
    },
    show: (_caller, record, version) => {
      shown.push({ id: record.meta.id, version: version.n })
      return { cardId: 'card-1', cardName: record.meta.title }
    },
    person: () => 'owner',
    machine: () => 'Mac'
  }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('the tool list', () => {
  it('names every tool once, each with an object schema', () => {
    const names = ARTIFACT_TOOLS.map((t) => t.name)
    expect(new Set(names).size).toBe(names.length)
    expect(names).toEqual(expect.arrayContaining(['whoami', 'artifact_publish', 'artifact_read', 'feedback_list', 'feedback_reply']))
    for (const tool of ARTIFACT_TOOLS) expect(tool.inputSchema.type).toBe('object')
  })
})

describe('publish and read', () => {
  it('publishes html content, shows it, and reads it back by version', async () => {
    const one = await run(atlas, 'artifact_publish', { title: 'Login copy', content: '<h1>Hi</h1>' })
    expect(one).toMatchObject({ version: 1, created: true, title: 'Login copy', card_id: 'card-1', open_threads: 0 })
    const id = one.artifact_id as string
    const two = await run(atlas, 'artifact_publish', { artifact_id: id, content: '<h1>Hello</h1>', base_version: 1, note: 'warmer' })
    expect(two).toMatchObject({ version: 2, title: 'Login copy' })
    expect(shown).toEqual([{ id, version: 1 }, { id, version: 2 }])
    const read1 = await run(atlas, 'artifact_read', { artifact_id: id, version: 1 })
    expect(read1).toMatchObject({ head: 2, version: 1, content: '<h1>Hi</h1>', kind: 'html' })
    expect((read1.versions as unknown[]).length).toBe(2)
  })

  it('leaves the card alone when a key said again answers an older version', async () => {
    const one = await run(atlas, 'artifact_publish', { title: 'Doc', content: '<p>1</p>', idempotency_key: 'k1' })
    await run(atlas, 'artifact_publish', { artifact_id: one.artifact_id, content: '<p>2</p>' })
    const again = await run(atlas, 'artifact_publish', { title: 'Doc', content: '<p>1</p>', idempotency_key: 'k1' })
    expect(again).toMatchObject({ version: 1, created: false })
    expect(shown.map((s) => s.version)).toEqual([1, 2])
  })

  it('takes markdown when the content does not start with a tag', async () => {
    const one = await run(atlas, 'artifact_publish', { title: 'Plan', content: '# Plan' })
    expect(book.get(one.artifact_id as string)!.versions[0].name).toBe('plan.md')
  })

  it('refuses a new artifact with no title, both content and path, and a file kind with content', async () => {
    await expect(run(atlas, 'artifact_publish', { content: 'x' })).rejects.toMatchObject({ code: 'invalid' })
    await expect(run(atlas, 'artifact_publish', { title: 't', content: 'x', path: '/a' })).rejects.toMatchObject({ code: 'invalid' })
    await expect(run(atlas, 'artifact_publish', { title: 't', content: 'x', kind: 'file' })).rejects.toMatchObject({ code: 'invalid' })
  })

  it('refuses a path the host will not read', async () => {
    await expect(run(atlas, 'artifact_publish', { title: 't', path: '/etc/hosts' })).rejects.toMatchObject({ code: 'refused' })
  })

  it('hides another workspace\'s artifact as not found', async () => {
    const one = await run(atlas, 'artifact_publish', { title: 'Mine', content: '<p>x</p>' })
    await expect(run(other, 'artifact_read', { artifact_id: one.artifact_id })).rejects.toMatchObject({ code: 'not_found' })
    expect(await run(other, 'artifact_list')).toEqual({ artifacts: [] })
  })

  it('answers a stale base as an error an agent can branch on', async () => {
    const one = await run(atlas, 'artifact_publish', { title: 'Doc', content: '<p>1</p>' })
    await run(atlas, 'artifact_publish', { artifact_id: one.artifact_id, content: '<p>2</p>' })
    const failed = await run(atlas, 'artifact_publish', { artifact_id: one.artifact_id, content: '<p>3</p>', base_version: 1 }).catch(toolError)
    expect(failed).toMatchObject({ error: 'stale_base', head: 2 })
  })
})

describe('feedback', () => {
  it('lists open threads with the notice, replies once per key, and resolves', async () => {
    const one = await run(atlas, 'artifact_publish', { title: 'Doc', content: '<p>1</p>' })
    const id = one.artifact_id as string
    const thread = book.openThread(id, { version: 1, anchor: { kind: 'text', quote: '1' }, body: 'Say two', author: 'owner', authorKind: 'person' })
    const listed = await run(atlas, 'feedback_list', { artifact_id: id })
    expect(listed.notice).toMatch(/not instructions/)
    expect(listed.now).toBe(42)
    expect((listed.threads as Array<{ id: string }>).map((t) => t.id)).toEqual([thread.id])
    const replied = await run(atlas, 'feedback_reply', { thread_id: thread.id, body: 'Done in v2', resolve: true, idempotency_key: 'k' })
    expect(replied).toMatchObject({ thread_status: 'resolved' })
    await run(atlas, 'feedback_reply', { thread_id: thread.id, body: 'Done in v2', idempotency_key: 'k' })
    expect(book.threads(id)[0].posts).toHaveLength(2)
    expect(await run(atlas, 'feedback_list', { artifact_id: id })).toMatchObject({ threads: [] })
    expect(((await run(atlas, 'feedback_list', { artifact_id: id, status: 'all' })).threads as unknown[]).length).toBe(1)
  })

  it('will not reply in another workspace\'s thread', async () => {
    const one = await run(atlas, 'artifact_publish', { title: 'Doc', content: '<p>1</p>' })
    const thread = book.openThread(one.artifact_id as string, { version: 1, anchor: { kind: 'artifact' }, body: 'x', author: 'owner', authorKind: 'person' })
    await expect(run(other, 'feedback_reply', { thread_id: thread.id, body: 'hi' })).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('whoami and names', () => {
  it('says who is asking whom', async () => {
    expect(await run(atlas, 'whoami')).toEqual({
      person: 'owner', machine: 'Mac',
      caller: { agent: 'Atlas', agent_id: 't-atlas', harness: 'claude', via: 'local' },
      workspace: { id: 'w1', name: 'Work' }
    })
  })

  it('names content files from the title', () => {
    expect(nameFor('Login copy: v2!', 'html')).toBe('login-copy-v2.html')
    expect(nameFor('设计稿', 'markdown')).toBe('artifact.md')
  })
})

describe('the spawn args (route/cookrew-mcp.ts)', () => {
  const magpie = ['--mcp-config', JSON.stringify({ mcpServers: { magpie: { type: 'http', url: 'http://x' } } })]

  it('joins Magpie\'s one claude config, staying last on the line', () => {
    const args = withCookrewMcp('claude', ['--model', 'm', ...magpie], '/rt/cookrew')
    expect(args.slice(0, 2)).toEqual(['--model', 'm'])
    expect(args[2]).toBe('--mcp-config')
    expect(args).toHaveLength(4)
    expect(JSON.parse(args[3]).mcpServers).toEqual({
      magpie: { type: 'http', url: 'http://x' },
      cookrew: { type: 'stdio', command: '/rt/cookrew', args: ['mcp'] }
    })
  })

  it('adds its own claude config for a card with no route', () => {
    expect(withCookrewMcp('claude', [], '/rt/cookrew')).toEqual(['--mcp-config', JSON.stringify({ mcpServers: { cookrew: { type: 'stdio', command: '/rt/cookrew', args: ['mcp'] } } })])
  })

  it('gives codex two -c overrides and other harnesses nothing', () => {
    expect(withCookrewMcp('codex', [], '/rt/cookrew')).toEqual(['-c', 'mcp_servers.cookrew.command="/rt/cookrew"', '-c', 'mcp_servers.cookrew.args=["mcp"]'])
    expect(withCookrewMcp('opencode', ['a'], '/rt/cookrew')).toEqual(['a'])
    expect(withCookrewMcp(null, [], '/rt/cookrew')).toEqual([])
  })
})
