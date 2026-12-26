/**
 * THE CODE A TURN RECORD IS MADE BY, AS ONE DIGEST (src/main/kept-turns.ts).
 *
 * cookrewd keeps a card's turn records for as long as its transcripts rest, a
 * restart included. A record kept by one build must not be answered by the
 * next when the parsers between them changed what a record says. So the
 * modules below, with everything they import, are bundled once, apart from
 * the daemon, and the digest of that code is built into the daemon
 * (daemon-build.mjs · __COOKREW_TURN_PARSERS__). It changes when the code
 * does, not with a comment or a blank line, and every kept answer is then
 * read from its transcripts again, once. The document a daemon keeps of a
 * transcript (src/main/kept-documents.ts) carries the same digest, and so
 * does the turn accumulator's state it keeps (src/main/kept-sync.ts).
 *
 * What it cannot see is how an answer is put together and numbered
 * (src/main/stream-adapters.ts, stream.ts, stream-materialise.ts): a change
 * there raises KEPT_TURNS_VERSION by hand.
 */
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import path from 'node:path'

/** A block and its fields, a turn's end, the record made of the two, and the read that settles the last turn. */
export const TURN_PARSERS = [
  'src/shared/trace-blocks.ts',
  'src/shared/session-turns.ts',
  'src/shared/stream-turns.ts',
  'src/main/stream-finality.ts',
  // What a kept document counts beside the parser (src/main/kept-documents.ts): a file's lines, the last block's span.
  'src/main/trace-lines.ts',
  'src/main/trace-span.ts'
]

/**
 * The code an agent's dials are read by (src/main/kept-dials.ts): the scan of a
 * session file and each harness's reader of a record. A reading is kept beside
 * the file it was read from for as long as that file rests, a restart
 * included; these and everything they import make another digest
 * (daemon-build.mjs · __COOKREW_DIAL_READERS__), and one kept under another is
 * not taken. Its own digest, so a change to a reader does not send every kept
 * turn record back to its transcripts.
 */
export const DIAL_READERS = [
  'src/main/tuning-scan.ts',
  'src/main/claude-tuning.ts',
  'src/main/codex-tuning.ts',
  'src/main/pi-tuning.ts'
]

/**
 * @param {string} root the repository
 * @param {readonly string[]} [entries] modules, relative to `root`
 * @returns {Promise<string>} forty hex digits
 */
export async function turnParsersDigest(root, entries = TURN_PARSERS) {
  const result = await build({
    absWorkingDir: root,
    entryPoints: entries.map((entry) => path.join(root, entry)),
    // Named, never written: several entry points need a place to be named in.
    outdir: path.join(root, 'out', 'turn-parsers'),
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    // The code alone: no comment, no layout, no path of the machine that built it.
    minifyWhitespace: true,
    minifySyntax: true,
    legalComments: 'none',
    logLevel: 'warning'
  })
  const hash = createHash('sha1')
  const files = [...result.outputFiles].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  for (const file of files) hash.update(path.basename(file.path)).update('\0').update(file.text).update('\0')
  return hash.digest('hex')
}
