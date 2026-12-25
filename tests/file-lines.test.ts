import { constants as bufferLimits } from 'node:buffer'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { eachLineOf, FILE_LINE_SPAN_BYTES, readFileLines } from '../src/main/file-lines'

describe('a growing file read by lines, a span at a time', () => {
  const dirs: string[] = []
  const dir = (): string => {
    const made = mkdtempSync(path.join(tmpdir(), 'cookrew-lines-'))
    dirs.push(made)
    return made
  }
  afterEach(() => {
    for (const made of dirs.splice(0)) rmSync(made, { recursive: true, force: true })
  })

  function fedBy(text: string, span: number): string[] {
    const bytes = Buffer.from(text, 'utf8')
    const lines: string[] = []
    eachLineOf((start, end) => bytes.subarray(start, end), bytes.length, (line) => lines.push(line), span)
    return lines
  }

  const TEXT = ['first', '第二行，带中文和 emoji 🙂', '', 'x'.repeat(300), 'last'].join('\n') + '\n' + 'half a line'

  it('gives the lines readFileSync would, whatever the span', () => {
    expect(fedBy(TEXT, 1 << 20)).toEqual(TEXT.split('\n'))
    for (const span of [1, 2, 3, 4, 5, 7, 16, 64, 255, 1000]) expect(fedBy(TEXT, span)).toEqual(TEXT.split('\n'))
  })

  it('takes a file that ends in a newline, or is empty, the way a split does', () => {
    for (const text of ['', '\n', 'a\n', 'a\n\n', 'a', '\n\na']) {
      expect(fedBy(text, 1 << 20)).toEqual(text.split('\n'))
      expect(fedBy(text, 1)).toEqual(text.split('\n'))
    }
  })

  it('reads the lines of a file on disk', () => {
    const file = path.join(dir(), 'a.jsonl')
    writeFileSync(file, TEXT, 'utf8')
    expect(readFileLines(file, 8)).toEqual(TEXT.split('\n'))
    expect(readFileLines(file)).toEqual(TEXT.split('\n'))
  })

  it(
    'reads lines longer than any string Node can hold',
    () => {
      // 600 MB never in memory at once: each span is made up from one line copied over and over.
      const line = Buffer.alloc(1 << 20, 0x61)
      line[line.length - 1] = 0x0a
      const size = 600 * (1 << 20)
      expect(size).toBeGreaterThan(bufferLimits.MAX_STRING_LENGTH)
      let lines = 0
      let longest = 0
      eachLineOf(
        (start, end) => {
          longest = Math.max(longest, end - start)
          const span = Buffer.allocUnsafe(end - start)
          for (let at = 0; at < span.length; at += line.length) line.copy(span, at)
          return span
        },
        size,
        () => {
          lines += 1
        }
      )
      // 600 lines, then the empty line a final newline ends with.
      expect(lines).toBe(601)
      expect(longest).toBe(FILE_LINE_SPAN_BYTES)
    },
    60_000
  )
})
