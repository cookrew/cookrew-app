import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * THE GATEWAY STANDS ON ITS OWN. Everything gateway/src/ runs is the
 * gateway's own or one of three pure shared files: the contracts
 * (src/shared/cloud.ts, src/shared/ops.ts) and the RFC 7638 thumbprint. Never the app, the
 * registry or the relay, and no npm package: only node's own modules, so the
 * bundle is one file that needs node and nothing else.
 */

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const GATEWAY_SRC = path.join(ROOT, 'gateway/src')
const SHARED = ['src/shared/cloud.ts', 'src/shared/ops.ts', 'src/shared/jwk-thumbprint.ts'].map((file) => path.join(ROOT, file))

const specifiersOf = (source: string): string[] => [
  ...new Set(
    [
      ...source.matchAll(/\b(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g),
      ...source.matchAll(/\bimport\s*['"]([^'"]+)['"]/g),
      ...source.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)
    ].map((match) => match[1])
  )
]

const resolveRelative = (from: string, specifier: string): string | null => {
  const base = path.resolve(path.dirname(from), specifier)
  return [base, `${base}.ts`, path.join(base, 'index.ts')].find((candidate) => existsSync(candidate) && candidate.endsWith('.ts')) ?? null
}

const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(path.join(dir, entry.name)) : entry.name.endsWith('.ts') ? [path.join(dir, entry.name)] : []
  )

function reach(): { files: Set<string>; bare: string[]; unresolved: string[] } {
  const files = new Set<string>()
  const bare: string[] = []
  const unresolved: string[] = []
  const queue = filesUnder(GATEWAY_SRC)
  while (queue.length > 0) {
    const file = queue.shift() as string
    if (files.has(file)) continue
    files.add(file)
    for (const specifier of specifiersOf(readFileSync(file, 'utf8'))) {
      if (!specifier.startsWith('.')) bare.push(specifier)
      else {
        const target = resolveRelative(file, specifier)
        if (target === null) unresolved.push(`${file}: ${specifier}`)
        else queue.push(target)
      }
    }
  }
  return { files, bare, unresolved }
}

describe('the gateway’s boundary', () => {
  const found = reach()

  it('reaches only its own files and the three pure shared ones', () => {
    const outside = [...found.files].filter((file) => !file.startsWith(GATEWAY_SRC + path.sep) && !SHARED.includes(file))
    expect(outside).toEqual([])
    expect(found.unresolved).toEqual([])
    expect(found.files.size).toBeGreaterThan(10)
  })

  it('imports node’s own modules and no package', () => {
    expect(found.bare.filter((specifier) => !specifier.startsWith('node:'))).toEqual([])
  })

  it('the shared files it reaches import nothing but node', () => {
    for (const file of SHARED) expect(specifiersOf(readFileSync(file, 'utf8')).filter((specifier) => !specifier.startsWith('node:'))).toEqual([])
  })
})
