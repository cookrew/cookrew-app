import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LooseWords, firstPromptOf, looseDoor, takenPrompt } from '../src/main/loose-words'

const dirs: string[] = []
/** A pile; `shared` is a sandbox's, where each word keeps its speaker's user id. */
function words(shared = false): LooseWords {
  const dir = mkdtempSync(path.join(tmpdir(), 'loose-'))
  dirs.push(dir)
  let t = 1_000
  return new LooseWords(dir, () => (t += 1000), shared)
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('loose words: the next @ takes them in', () => {
  it('the @ takes every loose word, one a line, its own last, and the pile is empty (a sandbox, nobody named)', () => {
    const w = words(true)
    w.add('w1', '登录先只做 Mac')
    w.add('w1', '  手机下周再说 ')
    const { prompt, take } = w.take('w1', 't-a', '@Reviewer 看一下')
    expect(prompt).toBe('登录先只做 Mac\n手机下周再说\n@Reviewer 看一下')
    expect(take.texts).toEqual(['登录先只做 Mac', '手机下周再说', '@Reviewer 看一下'])
    expect(w.list('w1').loose).toEqual([])
    expect(w.list('w1').taken).toHaveLength(1)
    // The next @ finds nothing loose: its words alone.
    expect(w.take('w1', 't-b', '@Planner 你呢').prompt).toBe('@Planner 你呢')
  })

  it('keeps the pile on disk, drops one on request, gives a failed handover back in front', () => {
    const w = words()
    const a = w.add('w1', 'a')
    w.add('w1', 'b')
    w.drop('w1', a.id)
    const again = new LooseWords((w as unknown as { dir: string }).dir)
    expect(again.list('w1').loose.map((x) => x.text)).toEqual(['b'])
    const { take } = again.take('w1', 't-a', 'go')
    again.add('w1', 'c')
    again.giveBack('w1', take)
    expect(again.list('w1').loose.map((x) => x.text)).toEqual(['b', 'c'])
    expect(again.list('w1').taken).toHaveLength(0)
  })

  it('refuses empty words and a workspace id that is not a token', () => {
    expect(() => words().add('w1', '   ')).toThrow('Nothing to say')
    expect(() => words().add('../x', 'a')).toThrow('Not a workspace id')
    expect(takenPrompt([' a ', '', 'b'])).toBe('a\nb')
  })
})

describe('loose words: each line its speaker\'s (owner 12-18)', () => {
  it('in a sandbox a word keeps who said it; the prompt is one "who: words" line a message, the @\'s last', () => {
    const w = words(true)
    expect(w.add('w1', '帮我处理一下这个issue', 'anvztor').who).toBe('anvztor')
    w.add('w1', '最后导出报告', ' drej\n')
    const { prompt, take } = w.take('w1', 't-a', '看一下', 'drej')
    expect(prompt).toBe('anvztor: 帮我处理一下这个issue\ndrej: 最后导出报告\ndrej: 看一下')
    expect(take.texts).toEqual(['帮我处理一下这个issue', '最后导出报告', '看一下'])
    expect(take.who).toEqual(['anvztor', 'drej', 'drej'])
  })

  it('on a personal computer a word carries no speaker: one bare line a message (owner 12-18 L316)', () => {
    const w = words()
    expect(w.add('w1', '帮我处理一下这个issue', 'anvztor').who).toBeUndefined()
    w.add('w1', '最后导出报告')
    const { prompt, take } = w.take('w1', 't-a', '看一下', 'anvztor')
    expect(prompt).toBe('帮我处理一下这个issue\n最后导出报告\n看一下')
    expect(take.who).toBeUndefined()
  })

  it('a failed handover gives the words back with their speakers', () => {
    const w = words(true)
    w.add('w1', 'a', 'anvztor')
    const { take } = w.take('w1', 't-a', 'go', 'drej')
    w.giveBack('w1', take)
    expect(w.list('w1').loose.map((x) => [x.who, x.text])).toEqual([['anvztor', 'a']])
  })

  it('nobody known: the words alone, as before', () => {
    expect(takenPrompt(['a', 'b'], ['', 'drej'])).toBe('a\ndrej: b')
  })

  it('the door dispatches the prompt, and gives the words back when it did not go', async () => {
    const w = words(true)
    const sent: string[] = []
    let status = 202
    const door = looseDoor(w, {
      focusedId: () => 'w1',
      agentWorkspace: (id) => (id === 't-a' ? 'w1' : null),
      wake: async () => undefined,
      dispatch: async (_id, text) => {
        sent.push(text)
        return { status, body: status === 202 ? { dispatchId: 'd1' } : { error: 'busy' } }
      }
    })
    door.add(undefined, '先只做 Mac', 'anvztor')
    expect((await door.take('t-a', '看一下', 'drej')).dispatchId).toBe('d1')
    expect(sent).toEqual(['anvztor: 先只做 Mac\ndrej: 看一下'])
    door.add('w1', 'b', 'anvztor')
    status = 500
    await expect(door.take('t-a', 'go', 'drej')).rejects.toThrow('busy')
    expect(door.list('w1').loose.map((x) => x.text)).toEqual(['b'])
    await expect(door.take('nobody', 'go')).rejects.toThrow('No such agent')
  })

  it('a new agent made from the box takes the waiting words into its first prompt (owner 12-18)', () => {
    const w = words()
    const door = looseDoor(w, {
      focusedId: () => 'w1',
      agentWorkspace: (id) => (id === 't-new' ? 'w1' : null),
      wake: async () => undefined,
      dispatch: async () => ({ status: 202, body: { dispatchId: 'd1' } })
    })
    expect(door.takeNew('t-new', '你来处理一下')).toBeNull()
    door.add('w1', '去掉菜单栏里的workspaces和agent light')
    const got = door.takeNew('t-new', '你来处理一下', 'anvztor')
    expect(got?.prompt).toBe('去掉菜单栏里的workspaces和agent light\n你来处理一下')
    expect(door.list('w1').loose).toEqual([])
    expect(door.list('w1').taken.at(-1)?.terminalId).toBe('t-new')
    got?.giveBack()
    expect(door.list('w1').loose.map((x) => x.text)).toEqual(['去掉菜单栏里的workspaces和agent light'])
    expect(door.list('w1').taken).toEqual([])
  })
})

describe('a new agent\'s first prompt (L452)', () => {
  it('a room member\'s make with nothing waiting is signed by them; the owner\'s own stays bare', () => {
    expect(firstPromptOf('写个登录页', null, 'qa-b-27b918')).toBe('qa-b-27b918: 写个登录页')
    expect(firstPromptOf('写个登录页', null)).toBe('写个登录页')
    expect(firstPromptOf('写个登录页', 'qa-a: 先看日志\nqa-b: 写个登录页', 'qa-b')).toBe('qa-a: 先看日志\nqa-b: 写个登录页')
    expect(firstPromptOf('', null, 'qa-b')).toBe('')
  })
})
