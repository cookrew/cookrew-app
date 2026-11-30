import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * THE RELAY STANDS ON ITS OWN. Everything relay/src/ runs — every file it
 * imports, and every file THOSE import — is the relay's own or one of four
 * shared wire definitions (the fourth, room-guest-routes.ts, is the one table
 * of routes a room's member may reach: the relay and the sandbox's door must
 * read the same one, and it imports nothing). Never the registry: the registry imports the relay
 * (and re-exports what it needs), never the reverse, which is what lets the
 * relay become its own package later. No npm package either: only node's own
 * modules, so the registry's esbuild bundle needs nothing new.
 *
 * relay/test/ is exempt on purpose: its parity tests exist to compare the
 * relay with the registry.
 */

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const RELAY_SRC = path.join(ROOT, 'relay/src')

/** The only files outside relay/src the relay may reach. */
const SHARED = ['src/shared/relay-frame.ts', 'src/shared/rtc-pair-kinds.ts', 'src/shared/machine-relay.ts', 'src/shared/room-guest-routes.ts'].map((file) =>
  path.join(ROOT, file)
)

/** Every module specifier a file names: imports, re-exports, side-effect and dynamic imports. */
function specifiersOf(source: string): string[] {
  const found = [
    ...source.matchAll(/\b(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g),
    ...source.matchAll(/\bimport\s*['"]([^'"]+)['"]/g),
    ...source.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)
  ]
  return [...new Set(found.map((match) => match[1]))]
}

const resolveRelative = (from: string, specifier: string): string | null => {
  const base = path.resolve(path.dirname(from), specifier)
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]
  return candidates.find((candidate) => existsSync(candidate) && candidate.endsWith('.ts')) ?? null
}

const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(path.join(dir, entry.name)) : entry.name.endsWith('.ts') ? [path.join(dir, entry.name)] : []
  )

interface Reach {
  files: ReadonlySet<string>
  bare: ReadonlyArray<{ file: string; specifier: string }>
  unresolved: ReadonlyArray<{ file: string; specifier: string }>
}

/** Everything reachable from relay/src, following relative imports to the end. */
function reachFromRelay(): Reach {
  const files = new Set<string>()
  const bare: { file: string; specifier: string }[] = []
  const unresolved: { file: string; specifier: string }[] = []
  const queue = filesUnder(RELAY_SRC)
  while (queue.length > 0) {
    const file = queue.shift()!
    if (files.has(file)) continue
    files.add(file)
    for (const specifier of specifiersOf(readFileSync(file, 'utf8'))) {
      if (!specifier.startsWith('.')) {
        bare.push({ file: path.relative(ROOT, file), specifier })
        continue
      }
      const target = resolveRelative(file, specifier)
      if (target === null) unresolved.push({ file: path.relative(ROOT, file), specifier })
      else queue.push(target)
    }
  }
  return { files, bare, unresolved }
}

describe('the relay’s boundary', () => {
  const reach = reachFromRelay()

  it('reads imports the way the files write them (so the walk below is not vacuous)', () => {
    expect(specifiersOf("import { a } from './a'\nimport type { B } from \"../b\"\nexport * from './c'\nimport './d'\nconst e = await import('./e')")).toEqual([
      './a',
      '../b',
      './c',
      './d',
      './e'
    ])
    expect(specifiersOf("import {\n  x,\n  type Y\n} from '../../registry/src/v2-http'")).toEqual(['../../registry/src/v2-http'])
    // The canvas relay's own imports are found, so the walk does start somewhere real.
    // Relative paths as the repo writes them, whatever separator this OS joins with.
    expect([...reach.files].map((file) => path.relative(ROOT, file).split(path.sep).join('/'))).toEqual(
      expect.arrayContaining(['relay/src/canvas.ts', 'relay/src/hub.ts', 'relay/src/link.ts', 'relay/src/gate.ts', 'src/shared/relay-frame.ts'])
    )
  })

  it('reaches nothing outside relay/src but the four shared wire files', () => {
    const outside = [...reach.files].filter((file) => !file.startsWith(RELAY_SRC + path.sep) && !SHARED.includes(file))
    expect(outside.map((file) => path.relative(ROOT, file))).toEqual([])
  })

  it('never names the registry, however indirectly', () => {
    expect([...reach.files].filter((file) => path.relative(ROOT, file).startsWith('registry/'))).toEqual([])
  })

  it('uses node’s own modules and no package', () => {
    expect(reach.bare.filter(({ specifier }) => !specifier.startsWith('node:'))).toEqual([])
  })

  it('resolves every relative import it makes', () => {
    expect(reach.unresolved).toEqual([])
  })
})
