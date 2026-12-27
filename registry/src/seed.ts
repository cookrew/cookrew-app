// The seed presets of a development registry, published for real.
//
// A command of its own (seed-main.ts, `npm run registry:seed`) and not a flag of the registry:
// publishing needs the desktop's scrubber, which brings every harness's code with it, and the
// registry is deployed as one file with a size limit
// (postmortem/2026-12-27-registry-bundle-test-red-over-its-size.md).
import { generateKeyPairSync } from 'node:crypto'
import type { RegistryStore } from './store'
import type { TransparencyLog } from './log'
import { buildManifest, signManifest } from '../../src/main/preset-publish'
import { scrubForPublish } from '../../src/main/preset-scrub'
import type { TeamSnapshot } from '../../src/main/teams'
import type { CanvasNode } from '../../src/shared/model'

const AUTHOR_DIR = '/Users/author/workspace/lab'

const terminal = (seq: number, name: string, preset: string, command = ''): CanvasNode =>
  ({
    kind: 'terminal',
    id: `seed-t${seq}`,
    name,
    preset,
    command,
    cwd: AUTHOR_DIR,
    orch: false,
    role: name,
    position: { x: 40 * seq, y: 40 * seq },
    size: { width: 420, height: 300 }
  }) as CanvasNode

interface Seed {
  readonly name: string
  readonly version: number
  readonly visibility: 'public' | 'identified'
  readonly nodes: readonly CanvasNode[]
}

/** The same three shapes the client seed uses, so both ends demo one story. */
export const SEEDS: readonly Seed[] = [
  { name: 'Deep Research', version: 2, visibility: 'public', nodes: [terminal(1, 'Scout', 'Claude Code')] },
  {
    name: 'Ship Crew',
    version: 4,
    visibility: 'public',
    nodes: [terminal(2, 'Forge', 'Claude Code'), terminal(3, 'Tinker', 'Codex'), terminal(4, 'Runner', 'Shell', 'npm run build')]
  },
  {
    // The 401 path needs traffic before M2 depends on it (approved in §2 of the
    // design note). In A1 this answers 403 — honest, because no identity exists
    // to offer yet — and A2 turns it into a real challenge with no route change.
    name: 'Pro Toolkit',
    version: 1,
    visibility: 'identified',
    nodes: [terminal(5, 'Auditor', 'Claude Code'), terminal(6, 'Sweeper', 'Shell', 'rm -rf ./dist')]
  }
]

/**
 * Every seed, published into `store` and said in `log`; how many. The caller has seen that
 * the store is empty.
 *
 * Published for real: scrubbed, built, signed. A preset that would not survive a genuine
 * publish is not written, so browsing the dev registry is evidence rather than decoration.
 */
export function seedPresets(store: RegistryStore, log: TransparencyLog, now: () => number = Date.now): number {
  for (const seed of SEEDS) {
    const snapshot: TeamSnapshot = {
      name: seed.name,
      savedAt: now(),
      dir: AUTHOR_DIR,
      dirs: [AUTHOR_DIR],
      nodes: [...seed.nodes],
      connections: [],
      turns: {}
    }
    const scrub = scrubForPublish(snapshot)
    if (!scrub.ok) throw new Error(`seed "${seed.name}" blocked by secret scan`)
    const built = buildManifest({ scrub, version: seed.version, author: { handle: 'cookrew-seed' } })
    if (!built.ok) throw new Error(`seed "${seed.name}" refused: ${built.reason}`)
    const { privateKey } = generateKeyPairSync('ed25519')
    const manifest = signManifest(built.manifest, privateKey)

    store.putBlob(built.teamBytes)
    store.putManifest({ manifest, teamName: seed.name, visibility: seed.visibility, identityId: 'webauthn:seed' })
    log.append({
      at: now(),
      kind: 'publish',
      presetId: manifest.id,
      version: seed.version,
      authorKeyId: manifest.author.keyId,
      // A3 replaces this with a real WebAuthn identity and countersignature.
      identityId: 'webauthn:seed'
    })
  }
  return SEEDS.length
}
