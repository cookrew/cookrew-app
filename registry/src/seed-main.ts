// npm run registry:seed -- [--data <dir>]
//
// Publishes the three seed presets (seed.ts) into an EMPTY data dir, so a fresh checkout has
// something to browse; then start the registry on the same dir. Refuses a store that holds
// any preset, rather than duplicating or overwriting.
import path from 'node:path'
import { RegistryStore } from './store'
import { TransparencyLog } from './log'
import { seedPresets } from './seed'

const args = process.argv.slice(2)
const at = args.indexOf('--data')
/** The registry's own default (main.ts). */
const DATA = path.resolve(at >= 0 && args[at + 1] ? args[at + 1] : path.join(process.cwd(), 'registry', 'data'))

const store = new RegistryStore(DATA)
const held = store.list().length
if (held > 0) {
  process.stderr.write(`refusing to seed: ${DATA} already holds ${held} preset(s)\n`)
  process.exit(1)
}
process.stdout.write(`seeded ${seedPresets(store, new TransparencyLog(DATA))} presets into ${DATA}\n`)
