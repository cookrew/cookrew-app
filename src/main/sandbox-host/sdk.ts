import type { E2bConnection } from './e2b-env'

/**
 * THE FEW E2B CALLS A HOST MAKES, behind one small interface: the host module
 * (host.ts) is tested against a fake of this, and only `loadE2bSdk` touches the
 * real package. It is loaded on first use with a dynamic import: its CommonJS
 * build requires an ES-only dependency that Electron's Node cannot require, and
 * a computer that makes no sandboxes never loads it at all.
 *
 * WHAT A SANDBOX SENDS BACK IS BOUNDED HERE (security review H3): a sandbox is
 * a computer another person's agent works in, and its output is its own. No
 * command's stdout or stderr is kept by the SDK (`retainOutput: false`); what
 * streams back is counted and the command killed past OUTPUT_CAP_BYTES; every
 * command and read has a host-side deadline; and a small file is read through
 * the files API, its size and kind checked first and the read itself cut at
 * the cap, so a file that grew or was swapped after the check costs nothing.
 */

export interface SandboxListing {
  readonly sandboxId: string
  readonly metadata: Readonly<Record<string, string>>
  readonly startedAt: number | null
  readonly endAt: number | null
}

export interface SandboxHandle {
  readonly sandboxId: string
  writeFile(file: string, data: string): Promise<void>
  /** A small regular file's text: null when it is no plain file, is larger than maxBytes, or is not read within timeoutMs. */
  readSmall(file: string, maxBytes: number, timeoutMs: number): Promise<string | null>
  /** Runs a fixed command line, keeping none of its output; rejects when it exits non-zero, writes too much or takes too long. */
  run(command: string, options?: { background?: boolean }): Promise<void>
  kill(): Promise<void>
}

export interface SandboxSdk {
  create(template: string, options: { timeoutMs: number; metadata: Record<string, string> }): Promise<SandboxHandle>
  connect(sandboxId: string): Promise<SandboxHandle>
  /** The running sandboxes whose metadata holds every pair given. */
  list(metadata: Record<string, string>): Promise<SandboxListing[]>
}

/** The most a command may write back, stdout and stderr together, before it is killed. */
export const OUTPUT_CAP_BYTES = 8 * 1024
/** How long a foreground command may run. */
export const RUN_MS = 60_000

interface LiveCommand {
  wait(): Promise<unknown>
  kill(): Promise<boolean>
  disconnect(): Promise<void>
}

/** The part of an E2B Sandbox this module uses: a fake of it is enough for tests. */
export interface LiveSandbox {
  readonly sandboxId: string
  readonly files: {
    write(file: string, data: string): Promise<unknown>
    getInfo(file: string, opts?: { requestTimeoutMs?: number }): Promise<{ type?: string; size: number; symlinkTarget?: string }>
    read(file: string, opts: { format: 'stream'; signal?: AbortSignal; requestTimeoutMs?: number; streamIdleTimeoutMs?: number }): Promise<ReadableStream<Uint8Array>>
  }
  readonly commands: {
    run(command: string, opts: { background: true; retainOutput: false; onStdout?: (data: string) => void; onStderr?: (data: string) => void; timeoutMs?: number }): Promise<LiveCommand>
  }
  kill(): Promise<unknown>
}

type E2b = typeof import('e2b/dist/index.mjs')

/** How long one control-plane call may take on the host's own E2B. */
const REQUEST_MS = 30_000
/** More than any sane host runs; the list stops paging past it. */
const LIST_PAGES = 10

const timeOf = (value: unknown): number | null => (value instanceof Date && Number.isFinite(value.getTime()) ? value.getTime() : null)

/** The work, or a rejection once `ms` have gone by (the work is not waited for after that). */
function deadline<T>(ms: number, work: Promise<T>, onLate: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onLate()
      reject(new Error('the sandbox took too long; out of time'))
    }, ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

async function readCapped(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<string | null> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) return null
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

export function handleOver(live: LiveSandbox, options: { runMs?: number } = {}): SandboxHandle {
  const runMs = options.runMs ?? RUN_MS
  return {
    sandboxId: live.sandboxId,
    writeFile: async (file, data) => {
      await live.files.write(file, data)
    },
    readSmall: async (file, maxBytes, timeoutMs) => {
      const abort = new AbortController()
      const read = (async (): Promise<string | null> => {
        const info = await live.files.getInfo(file, { requestTimeoutMs: timeoutMs })
        if (info.type !== 'file' || info.symlinkTarget || !(info.size <= maxBytes)) return null
        const stream = await live.files.read(file, { format: 'stream', signal: abort.signal, requestTimeoutMs: timeoutMs, streamIdleTimeoutMs: timeoutMs })
        return readCapped(stream, maxBytes)
      })()
      return deadline(timeoutMs, read, () => abort.abort()).catch(() => null)
    },
    run: async (command, opts = {}) => {
      if (opts.background === true) {
        // Started and let go: nothing it writes is streamed here, kept or waited for.
        const started = await live.commands.run(command, { background: true, retainOutput: false })
        await started.disconnect()
        return
      }
      let bytes = 0
      let flooded = false
      let started: LiveCommand | null = null
      const count = (data: string): void => {
        bytes += Buffer.byteLength(data)
        if (bytes > OUTPUT_CAP_BYTES && !flooded) {
          flooded = true
          void started?.kill().catch(() => false)
        }
      }
      started = await live.commands.run(command, { background: true, retainOutput: false, onStdout: count, onStderr: count, timeoutMs: runMs })
      const running = started
      if (flooded) await running.kill().catch(() => false)
      let late = false
      await deadline(runMs, running.wait(), () => {
        late = true
        void running.kill().catch(() => false)
      }).catch((error: unknown) => {
        if (flooded) throw new Error('the sandbox wrote more output than the host reads')
        throw late ? new Error('the sandbox took too long; out of time') : error
      })
      if (flooded) throw new Error('the sandbox wrote more output than the host reads')
    },
    kill: async () => {
      await live.kill()
    }
  }
}

/** The real SDK, its connection given on every call (never through process.env). */
export async function loadE2bSdk(connection: E2bConnection): Promise<SandboxSdk> {
  // The ES build by name: `e2b` has no exports map, so a bare import lands on its CommonJS main,
  // which requires the ES-only chalk and throws in Electron's Node (tests/sandbox-host-sdk-load.test.ts).
  const e2b: E2b = await import('e2b/dist/index.mjs')
  const opts = { ...connection, requestTimeoutMs: REQUEST_MS }
  const wrap = (live: InstanceType<E2b['Sandbox']>): SandboxHandle => handleOver(live as unknown as LiveSandbox)
  return {
    create: async (template, options) => wrap(await e2b.Sandbox.create(template, { ...opts, ...options })),
    connect: async (sandboxId) => wrap(await e2b.Sandbox.connect(sandboxId, opts)),
    list: async (metadata) => {
      const pages = e2b.Sandbox.list({ ...opts, query: { metadata, state: ['running'] } })
      const found: SandboxListing[] = []
      for (let page = 0; page < LIST_PAGES && pages.hasNext; page += 1) {
        const items = await pages.nextItems()
        found.push(...items.map((info) => ({ sandboxId: info.sandboxId, metadata: info.metadata ?? {}, startedAt: timeOf(info.startedAt), endAt: timeOf(info.endAt) })))
      }
      return found
    }
  }
}
