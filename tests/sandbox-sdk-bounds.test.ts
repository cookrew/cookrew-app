import { describe, expect, it } from 'vitest'
import { handleOver, OUTPUT_CAP_BYTES, type LiveSandbox } from '../src/main/sandbox-host/sdk'

/**
 * WHAT A SANDBOX SENDS BACK IS BOUNDED ON THE HOST (security review H3,
 * sandbox-host/sdk.ts): no command's output is kept by the SDK, a command
 * that writes past the cap is killed, every command and read has a host-side
 * deadline, and a state file is read through the files API, its size checked
 * first and the read itself cut at the cap.
 */

type RunOpts = { background?: boolean; retainOutput?: boolean; onStdout?: (d: string) => void; onStderr?: (d: string) => void; timeoutMs?: number }

function fakeLive(options: { flood?: number; hang?: boolean; exit?: number; info?: { type: string; size: number; symlinkTarget?: string }; content?: string; stall?: boolean } = {}) {
  const seen: { command: string; opts: RunOpts }[] = []
  const killed: string[] = []
  const disconnected: string[] = []
  const live: LiveSandbox = {
    sandboxId: 'isb-1',
    files: {
      write: async () => undefined,
      getInfo: async () => options.info ?? { type: 'file', size: (options.content ?? '').length },
      read: async (_path, opts) => {
        const text = options.content ?? ''
        let sent = false
        return new ReadableStream<Uint8Array>({
          pull(controller) {
            if (options.stall) {
              opts.signal?.addEventListener('abort', () => controller.error(new Error('aborted')))
              return new Promise(() => undefined)
            }
            if (!sent) {
              sent = true
              controller.enqueue(new TextEncoder().encode(text))
              return undefined
            }
            controller.close()
            return undefined
          }
        })
      }
    },
    commands: {
      run: async (command, opts) => {
        seen.push({ command, opts })
        let stop: () => void = () => undefined
        const done = new Promise<{ exitCode: number }>((resolve, reject) => {
          stop = () => reject(new Error('killed'))
          if (options.flood) {
            for (let i = 0; i < options.flood; i += 1) opts.onStdout?.('x'.repeat(1024))
          }
          if (!options.hang) setTimeout(() => (options.exit ? reject(Object.assign(new Error('exit'), { exitCode: options.exit })) : resolve({ exitCode: 0 })), 0)
        })
        return {
          wait: () => done,
          kill: async () => {
            killed.push(command)
            stop()
            return true
          },
          disconnect: async () => void disconnected.push(command)
        }
      }
    },
    kill: async () => undefined
  }
  return { live, seen, killed, disconnected }
}

describe('handleOver · run', () => {
  it('keeps no output, and kills a command that writes past the cap', async () => {
    const { live, seen, killed } = fakeLive({ flood: 64 })
    await expect(handleOver(live).run('cat /dev/urandom')).rejects.toThrow(/output/)
    expect(seen[0].opts.retainOutput).toBe(false)
    expect(killed).toEqual(['cat /dev/urandom'])
    expect(OUTPUT_CAP_BYTES).toBeLessThanOrEqual(8 * 1024)
  })

  it('kills a command past its deadline', async () => {
    const { live, killed } = fakeLive({ hang: true })
    await expect(handleOver(live, { runMs: 30 }).run('sleep 999')).rejects.toThrow(/time/)
    expect(killed).toEqual(['sleep 999'])
  })

  it('a background command is started, keeps nothing, and is let go', async () => {
    const { live, seen, disconnected } = fakeLive({ hang: true })
    await handleOver(live).run('/opt/cookrew-boot/start.sh', { background: true })
    expect(seen[0].opts).toMatchObject({ background: true, retainOutput: false })
    expect(disconnected).toEqual(['/opt/cookrew-boot/start.sh'])
  })

  it('a non-zero exit rejects', async () => {
    const { live } = fakeLive({ exit: 3 })
    await expect(handleOver(live).run('false')).rejects.toThrow()
  })
})

describe('handleOver · readSmall', () => {
  it('reads a small regular file', async () => {
    const { live } = fakeLive({ content: '{"step":"ready","at":1}' })
    expect(await handleOver(live).readSmall('/s.json', 4096, 1000)).toBe('{"step":"ready","at":1}')
  })

  it('refuses a file its size says is too big, a symlink, or no file', async () => {
    for (const info of [{ type: 'file', size: 5000 }, { type: 'file', size: 10, symlinkTarget: '/etc/x' }, { type: 'dir', size: 0 }]) {
      const { live } = fakeLive({ info, content: 'x' })
      expect(await handleOver(live).readSmall('/s.json', 4096, 1000), JSON.stringify(info)).toBeNull()
    }
  })

  it('cuts a read that grows past the cap after its size was checked', async () => {
    const { live } = fakeLive({ info: { type: 'file', size: 10 }, content: 'y'.repeat(9000) })
    expect(await handleOver(live).readSmall('/s.json', 4096, 1000)).toBeNull()
  })

  it('gives up on a read that stalls, at its deadline', async () => {
    const { live } = fakeLive({ info: { type: 'file', size: 10 }, stall: true })
    const started = Date.now()
    expect(await handleOver(live).readSmall('/s.json', 4096, 50)).toBeNull()
    expect(Date.now() - started).toBeLessThan(1000)
  })
})
