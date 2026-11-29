import type { E2bConnection } from './e2b-env'

/**
 * THE FEW E2B CALLS A HOST MAKES, behind one small interface: the host module
 * (host.ts) is tested against a fake of this, and only `loadE2bSdk` touches the
 * real package. It is loaded on first use with a dynamic import: its CommonJS
 * build requires an ES-only dependency that Electron's Node cannot require, and
 * a computer that makes no sandboxes never loads it at all.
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
  /**
   * A fixed command's standard output, or null when it exits non-zero. Ended at
   * `timeoutMs` (rejects): what a sandbox answers is never waited on for long.
   */
  output(command: string, timeoutMs: number): Promise<string | null>
  /** Runs a fixed command line; rejects when it exits non-zero. */
  run(command: string, options?: { background?: boolean }): Promise<void>
  kill(): Promise<void>
}

export interface SandboxSdk {
  create(template: string, options: { timeoutMs: number; metadata: Record<string, string> }): Promise<SandboxHandle>
  connect(sandboxId: string): Promise<SandboxHandle>
  /** The running sandboxes whose metadata holds every pair given. */
  list(metadata: Record<string, string>): Promise<SandboxListing[]>
}

type E2b = typeof import('e2b/dist/index.mjs')
type Live = InstanceType<E2b['Sandbox']>

/** How long one control-plane call may take on the host's own E2B. */
const REQUEST_MS = 30_000
/** More than any sane host runs; the list stops paging past it. */
const LIST_PAGES = 10

const timeOf = (value: unknown): number | null => (value instanceof Date && Number.isFinite(value.getTime()) ? value.getTime() : null)

function handleOf(e2b: E2b, live: Live): SandboxHandle {
  return {
    sandboxId: live.sandboxId,
    writeFile: async (file, data) => {
      await live.files.write(file, data)
    },
    output: async (command, timeoutMs) => {
      try {
        return (await live.commands.run(command, { timeoutMs, requestTimeoutMs: timeoutMs })).stdout
      } catch (error) {
        if (error instanceof e2b.CommandExitError) return null
        throw error
      }
    },
    run: async (command, options = {}) => {
      if (options.background === true) {
        await live.commands.run(command, { background: true })
        return
      }
      await live.commands.run(command)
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
  return {
    create: async (template, options) => handleOf(e2b, await e2b.Sandbox.create(template, { ...opts, ...options })),
    connect: async (sandboxId) => handleOf(e2b, await e2b.Sandbox.connect(sandboxId, opts)),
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
