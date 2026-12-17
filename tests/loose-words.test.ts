import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LooseWords, takenPrompt } from '../src/main/loose-words'

const dirs: string[] = []
function words(): LooseWords {
  const dir = mkdtempSync(path.join(tmpdir(), 'loose-'))
  dirs.push(dir)
  let t = 1_000
  return new LooseWords(dir, () => (t += 1000))
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('loose words: the next @ takes them in', () => {
  it('the @ takes every loose word, one a line, its own last, and the pile is empty', () => {
    const w = words()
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
