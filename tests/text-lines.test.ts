import net from 'node:net'
import { constants as bufferConstants } from 'node:buffer'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { describe, expect, it } from 'vitest'
import { NO_APP_CLI_SOCKET } from './support/ipc-path'
import { LINE_MAX, peerLines, textLines } from '../src/main/text-lines'
import { startSocketServer } from '../src/main/socket-server'

/** The loop every line reader had before: the whole buffer is searched again on every chunk. */
function oldLines(onLine: (line: string) => void): (chunk: string) => void {
  let buffer = ''
  return (chunk) => {
    buffer += chunk
    let at = buffer.indexOf('\n')
    while (at >= 0) {
      const line = buffer.slice(0, at)
      buffer = buffer.slice(at + 1)
      at = buffer.indexOf('\n')
      onLine(line)
    }
  }
}

/** A small seeded generator, so a failing split can be run again. */
function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

const collect = (make: (onLine: (line: string) => void) => (chunk: string) => void, chunks: readonly string[]): string[] => {
  const lines: string[] = []
  const push = make((line) => lines.push(line))
  for (const chunk of chunks) push(chunk)
  return lines
}

describe('textLines', () => {
  it('gives each whole line once, in order, however the text is cut', () => {
    expect(collect(textLines, ['one\ntw', 'o\n', '\n', 'thr', 'e', 'e\nfour'])).toEqual(['one', 'two', '', 'three'])
  })

  it('keeps the start of a line until its newline comes', () => {
    const lines: string[] = []
    const push = textLines((line) => lines.push(line))
    push('half')
    push(' of a line')
    expect(lines).toEqual([])
    push('\n')
    expect(lines).toEqual(['half of a line'])
  })

  it('says what the old loop said for any cut of any text', () => {
    const random = seeded(20261225)
    for (let round = 0; round < 300; round += 1) {
      const words = Array.from({ length: Math.floor(random() * 40) }, () => {
        const pick = random()
        if (pick < 0.3) return '\n'
        if (pick < 0.4) return '\n\n'
        return 'x'.repeat(Math.floor(random() * 30)) + (pick < 0.7 ? '\n' : '')
      })
      const text = words.join('')
      const chunks: string[] = []
      for (let at = 0; at < text.length; ) {
        const size = 1 + Math.floor(random() * 25)
        chunks.push(text.slice(at, at + size))
        at += size
      }
      expect(collect(textLines, chunks), `round ${round}`).toEqual(collect(oldLines, chunks))
    }
  })

  it('spends the line a listener threw on and gives the rest of that chunk with the next', () => {
    const lines: string[] = []
    const push = textLines((line) => {
      if (line === 'bad') throw new Error('refused')
      lines.push(line)
    })
    expect(() => push('first\nbad\nsecond\nthi')).toThrow('refused')
    expect(lines).toEqual(['first'])
    push('rd\n')
    expect(lines).toEqual(['first', 'second', 'third'])
  })

  it('reads a long line in time linear in its length (the old loop copied it again for every chunk)', () => {
    const piece = 'y'.repeat(512)
    const chunks = [...Array.from({ length: 2048 }, () => piece), '\n']
    const timed = (make: typeof textLines): { ms: number; lines: string[] } => {
      const from = performance.now()
      const lines = collect(make, chunks)
      return { ms: performance.now() - from, lines }
    }
    const before = timed(oldLines)
    const now = timed(textLines)
    expect(now.lines).toEqual(before.lines)
    expect(now.lines[0]).toHaveLength(512 * 2048)
    expect(now.ms * 10).toBeLessThan(before.ms)
  })
})

describe('a line with no end', () => {
  it('is let go as it comes, skipped up to its newline, and told of once', () => {
    const lines: string[] = []
    let long = 0
    const push = textLines((line) => lines.push(line), () => { long += 1 }, 10)
    push('short\n0123456789\n') // a line of exactly the most kept is a line
    push('01234')
    push('567890') // eleven by now: let go
    push('still that line')
    push(' and its end\nnext\n')
    expect(lines).toEqual(['short', '0123456789', 'next'])
    expect(long).toBe(1)
    push('whole in one chunk, and too long\nlast\n')
    push('held')
    push(' and then too long by its end\nafter\n')
    expect(lines).toEqual(['short', '0123456789', 'next', 'last', 'after'])
    expect(long).toBe(3)
  })

  it('never ends the reader by what its hearer throws', () => {
    const lines: string[] = []
    const push = textLines((line) => lines.push(line), () => { throw new Error('the hearer broke') }, 4)
    expect(() => push('0123456789')).not.toThrow()
    push('\nok\n')
    expect(lines).toEqual(['ok'])
  })

  it('keeps under what a join can make, so the join never throws in a stream’s listener', () => {
    expect(LINE_MAX).toBeGreaterThanOrEqual(64 * 1024 * 1024)
    expect(LINE_MAX * 2).toBeLessThanOrEqual(bufferConstants.MAX_STRING_LENGTH + 1024)
  })

  it('is a fault to a line another machine wrote, and the line after it is read', () => {
    const faults: unknown[] = []
    const lines: string[] = []
    const push = peerLines((line) => {
      if (line === 'bad') throw new Error('refused')
      lines.push(line)
    }, (error) => faults.push(error))
    push('one\nbad\ntwo\n')
    expect(lines).toEqual(['one', 'two'])
    expect(faults).toHaveLength(1)
  })
})

describe.skipIf(NO_APP_CLI_SOCKET)('the CLI socket reads its lines through textLines', () => {
  it('answers a request whose character was cut in two by a chunk', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'txl-'))
    const deps = { ptys: { socketPath: path.join(dir, 'cookrew.sock') } } as unknown as Parameters<typeof startSocketServer>[0]
    const { server, claim } = startSocketServer(deps)
    try {
      expect((await claim).owned).toBe(true)
      const id = '问一个问题'
      const bytes = Buffer.from(`${JSON.stringify({ id, cmd: 'no-such-command', args: [] })}\n`, 'utf8')
      // Cut inside the first character of the id: three bytes, one in the first chunk.
      const cut = bytes.indexOf(Buffer.from('问', 'utf8')) + 1
      const answer = await new Promise<string>((resolve, reject) => {
        const socket = net.createConnection(path.join(dir, 'cookrew.sock'))
        let heard = ''
        socket.setEncoding('utf8')
        socket.on('data', (text: string) => {
          heard += text
          if (heard.includes('\n')) {
            socket.destroy()
            resolve(heard)
          }
        })
        socket.on('error', reject)
        socket.on('connect', () => {
          socket.write(bytes.subarray(0, cut))
          setTimeout(() => socket.write(bytes.subarray(cut)), 40)
        })
      })
      expect((JSON.parse(answer) as { id: string }).id).toBe(id)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('answers JSON that is no request, where its CLI used to wait for good', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'txl-'))
    const deps = { ptys: { socketPath: path.join(dir, 'cookrew.sock') } } as unknown as Parameters<typeof startSocketServer>[0]
    const { server, claim } = startSocketServer(deps)
    try {
      expect((await claim).owned).toBe(true)
      const heard = await new Promise<string[]>((resolve, reject) => {
        const socket = net.createConnection(path.join(dir, 'cookrew.sock'))
        let text = ''
        const giveUp = setTimeout(() => {
          socket.destroy()
          resolve(text.split('\n').filter((line) => line !== ''))
        }, 1500)
        socket.setEncoding('utf8')
        socket.on('data', (piece: string) => {
          text += piece
          const lines = text.split('\n').filter((line) => line !== '')
          if (lines.length === 3) {
            clearTimeout(giveUp)
            socket.destroy()
            resolve(lines)
          }
        })
        socket.on('error', reject)
        socket.on('connect', () => socket.write('null\n[1]\n7\n'))
      })
      expect(heard.map((line) => (JSON.parse(line) as { ok: boolean; error: string }).error)).toEqual(['Bad request JSON', 'Bad request JSON', 'Bad request JSON'])
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
