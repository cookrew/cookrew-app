// THE STATE FOLDER IS ITS OWNER'S ALONE (main/private-state.ts): made so, narrowed once at a start
// where an older version made it open, and never a reason not to start.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AgentRegistry } from '../src/main/agent-registry'
import { saveAttachment } from '../src/main/attachments'
import { EventLog } from '../src/main/event-log'
import { closeStateRoot, narrowKeptState } from '../src/main/private-state'
import { WorkspaceStore } from '../src/main/store'

const mode = (at: string): string => (statSync(at).mode & 0o777).toString(8)
let box: string
let root: string
const said: string[] = []
const say = (line: string): void => void said.push(line)

beforeEach(() => {
  box = mkdtempSync(path.join(tmpdir(), 'private-state-'))
  root = path.join(box, 'state')
  said.length = 0
})
afterEach(() => {
  if (existsSync(root)) chmodSync(root, 0o700)
  rmSync(box, { recursive: true, force: true })
})

/** A file as an older version wrote it, whatever this shell's umask. */
const old = (name: string, bits = 0o644): string => {
  const at = path.join(root, name)
  mkdirSync(path.dirname(at), { recursive: true })
  for (let dir = path.dirname(at); dir.startsWith(root); dir = path.dirname(dir)) chmodSync(dir, 0o755)
  writeFileSync(at, 'words')
  chmodSync(at, bits)
  return at
}

describe.skipIf(process.platform === 'win32')('the state folder, at a start', () => {
  it('is made closed, and closed where an older version left it open, with nothing in it changed', () => {
    closeStateRoot(root)
    expect(mode(root)).toBe('700')
    const kept = old('skin.json')
    expect(mode(root)).toBe('755')
    closeStateRoot(root)
    expect(mode(root)).toBe('700')
    expect([mode(kept), readFileSync(kept, 'utf8')]).toEqual(['644', 'words'])
    // What its owner may do is never widened.
    chmodSync(root, 0o500)
    closeStateRoot(root)
    expect(mode(root)).toBe('500')
  })

  it('narrows the files that hold a person\'s words, folders and all, and nothing else', async () => {
    const words = ['workspaces/w1/workspace.json', 'workspaces/w1/notes/n1.md', 'attachments/a.png', 'registry.json', 'agents.json', 'events.jsonl', 'events.2.jsonl'].map((name) => old(name))
    const tool = old('attachments/run.sh', 0o755)
    const other = old('bin/cookrew', 0o755)
    expect(await narrowKeptState(root)).toBe(words.length + 1 + 4)
    expect(words.map(mode)).toEqual(words.map(() => '600'))
    expect(['workspaces', 'workspaces/w1', 'workspaces/w1/notes', 'attachments'].map((dir) => mode(path.join(root, dir)))).toEqual(['700', '700', '700', '700'])
    expect([mode(tool), mode(other)]).toEqual(['700', '755'])
    expect(await narrowKeptState(root)).toBe(0)
    expect(said).toEqual([])
  })

  it('never follows a link out of the folder', async () => {
    const outside = path.join(box, 'outside.md')
    writeFileSync(outside, 'theirs')
    chmodSync(outside, 0o644)
    old('workspaces/w1/workspace.json')
    symlinkSync(outside, path.join(root, 'workspaces', 'w1', 'link.md'))
    symlinkSync(box, path.join(root, 'attachments'))
    await narrowKeptState(root)
    expect(mode(outside)).toBe('644')
  })

  it('a folder that cannot be closed is said, without its path, and stops nothing', async () => {
    writeFileSync(path.join(box, 'file'), '')
    expect(() => closeStateRoot(path.join(box, 'file', 'state'), process.platform, say)).not.toThrow()
    await expect(narrowKeptState(path.join(box, 'file', 'state'), process.platform, say)).resolves.toBe(0)
    expect(said).toHaveLength(2)
    expect(said.join()).not.toContain(box)
    expect(said.join()).toMatch(/ENOTDIR/)
  })

  it('leaves the home folder itself, and Windows, as they are', async () => {
    const home = process.env.HOME
    process.env.HOME = box // not this computer's own
    try {
      chmodSync(box, 0o755)
      closeStateRoot(homedir())
      expect([homedir(), mode(box)]).toEqual([box, '755'])
    } finally {
      process.env.HOME = home
    }
    const kept = old('agents.json')
    closeStateRoot(root, 'win32')
    expect(await narrowKeptState(root, 'win32')).toBe(0)
    expect([mode(root), mode(kept)]).toEqual(['755', '644'])
  })
})

describe.skipIf(process.platform === 'win32')('what is written new', () => {
  it('is private in its own right, whatever the umask', () => {
    const umask = process.umask(0)
    try {
      new WorkspaceStore(root)
      const registry = new AgentRegistry(path.join(root, 'agents.json'))
      ;(registry as unknown as { save(): void }).save()
      const log = new EventLog(path.join(root, 'events.jsonl'))
      log.append({ type: 'terminal.booted', actor: 'agent' } as never)
      log.flush()
      const picture = saveAttachment(path.join(root, 'attachments'), 'a.png', Buffer.from('x'))
      const [id] = readdirSync(path.join(root, 'workspaces'))
      const files = [path.join(root, 'registry.json'), path.join(root, 'workspaces', id, 'workspace.json'), path.join(root, 'agents.json'), path.join(root, 'events.jsonl'), picture]
      expect(files.filter(existsSync).map((at) => [path.basename(at), mode(at)])).toEqual(files.map((at) => [path.basename(at), '600']))
      expect([root, path.join(root, 'workspaces'), path.join(root, 'workspaces', id), path.join(root, 'attachments')].map(mode)).toEqual(['700', '700', '700', '700'])
    } finally {
      process.umask(umask)
    }
  })
})
