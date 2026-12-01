// Writes app/fingerprint-words.json from src/shared/fingerprint-words.ts: the
// 2048 words a key fingerprint is spoken in (unlock_crypto.go embeds it).
// Run from native/: node parity/oracle/fingerprint-words.mjs
import { build } from 'esbuild'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [out] } = await build({
  absWorkingDir: repo, entryPoints: ['src/shared/fingerprint-words.ts'], bundle: true, format: 'esm',
  platform: 'node', write: false, logLevel: 'error',
})
const v = await import(`data:text/javascript;base64,${Buffer.from(out.contents).toString('base64')}`)
if (v.FINGERPRINT_WORDS.length !== 2048) throw new Error(`expected 2048 words, got ${v.FINGERPRINT_WORDS.length}`)
writeFileSync(fileURLToPath(new URL('../../app/fingerprint-words.json', import.meta.url)), JSON.stringify(v.FINGERPRINT_WORDS) + '\n')
