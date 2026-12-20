import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

/**
 * IPC channel names are strings, so nothing in the type system stops two
 * handlers claiming one channel or a caller invoking one main never registered.
 * Both happened: `preset:list` was registered twice — Electron THROWS on the
 * second registration, and because the block has no try/catch it took every
 * handler after it with it — while the preload aliased two different methods
 * onto that same channel, so the survivor returned the wrong shape entirely.
 *
 * Neither typecheck nor any unit test could see it, because the failure lives
 * in agreement between two files and only shows when Electron boots. These
 * checks read the source instead, so the same class of mistake fails in
 * `npm test` rather than at runtime on someone's canvas.
 *
 * The React preload is gone (2026-12-20): main's handlers are now called by the
 * MyGo app over the owner link (native/core/ownerlink, native/core/source), so
 * that is the caller side checked here.
 */

const root = path.join(__dirname, '..')

const matchAll = (src: string, re: RegExp): string[] =>
  [...src.matchAll(re)].map((m) => m[1])

/**
 * Registrations across the WHOLE main tree, not just index.ts. Two forms count:
 * `ipcMain.handle('x')` directly, and `handle('x')` inside a module that was
 * given ipcMain.handle as a parameter — restore.ts registers that way, and a
 * scrape that missed it would have called its channels orphans.
 *
 * Scanning every file is also what makes the duplicate check meaningful: the
 * same channel claimed from two different modules fails exactly the same way as
 * two claims in one file.
 */
function mainSources(): string[] {
  const dir = path.join(root, 'src/main')
  // Every folder under main too: a feature folder (room/) registers its own channels.
  return (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.ts'))
    .map((f) => readFileSync(path.join(dir, f), 'utf8'))
}

/**
 * A THIRD FORM: a declared channel table.
 *
 * The account surface (account-ipc.ts) registers its channels by iterating a
 * `const ACCOUNT_CHANNELS = [...] as const` and handing each to a `register`
 * the call site supplies — which is what applies the owner-only guard to all
 * of them by construction instead of twelve times by hand. No channel name is
 * ever spelled next to `ipcMain.handle`, so the two scrapes above see none of
 * them and would call every one of their preload methods an orphan.
 *
 * Reading the table is not a loophole: the module's own test asserts that
 * `registerAccountIpc` registers exactly this set and nothing else, so the
 * array IS the registration.
 */
const declaredTables = (src: string): string[] =>
  [...src.matchAll(/const\s+\w*_CHANNELS\s*=\s*\[([\s\S]*?)\]\s*as const/g)].flatMap((m) =>
    matchAll(m[1], /['"]([^'"]+)['"]/g)
  )

const handled = (): string[] =>
  mainSources().flatMap((src) => [
    ...matchAll(src, /ipcMain\.handle\(\s*['"]([^'"]+)['"]/g),
    ...matchAll(src, /(?<!\.)\bhandle\(\s*['"]([^'"]+)['"]/g),
    ...declaredTables(src)
  ])

/** Go sources (tests excluded) that may call main over the owner link. */
function goSources(): string[] {
  const dir = path.join(root, 'native')
  return (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.go') && !f.endsWith('_test.go'))
    .map((f) => readFileSync(path.join(dir, f), 'utf8'))
}

/**
 * Channels the Go side invokes by a literal name: `invoke(ctx, "x", …)` / `Invoke(ctx, "x")`.
 * A built name (`"route:share-"+action`) is not a literal and is left out.
 */
const invoked = (): string[] =>
  goSources().flatMap((src) => matchAll(src, /\b[iI]nvoke\(\s*ctx,\s*"([a-z][\w-]*:[\w:.-]+)"\s*[,)]/g))

describe('ipcMain channels are registered exactly once', () => {
  it('has no duplicate handler registration', () => {
    const seen = new Map<string, number>()
    for (const channel of handled()) seen.set(channel, (seen.get(channel) ?? 0) + 1)
    const duplicates = [...seen.entries()].filter(([, n]) => n > 1).map(([c, n]) => `${c} (${n}x)`)
    // Electron throws "Attempted to register a second handler for <channel>",
    // and the throw kills every registration that follows it in the block.
    expect(duplicates).toEqual([])
  })

  it('registers a non-trivial number of channels — the scrape still works', () => {
    // Guards the test itself: a regex that silently stops matching would make
    // the duplicate check vacuously pass forever.
    expect(handled().length).toBeGreaterThan(30)
  })
})

describe('every owner-link invoke from the Go app has a main handler', () => {
  it('names no channel that main does not register', () => {
    const registered = new Set(handled())
    const orphans = [...new Set(invoked())].filter((c) => !registered.has(c))
    expect(orphans).toEqual([])
  })

  it('scrapes a non-trivial number of invokes', () => {
    expect(invoked().length).toBeGreaterThan(30)
  })
})

describe('the harness preset list keeps its own channel', () => {
  it('keeps preset:list for harness presets only', () => {
    expect(handled().filter((c) => c === 'preset:list')).toHaveLength(1)
  })
})
