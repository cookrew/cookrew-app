// The integration's entries (M16): the renderer's own expressions, read out
// of its source and evaluated, as the oracle for app/entries.go and
// app/board_select.go. Neither is exported — they are inline in a component —
// so the oracle takes the expression text itself and fails loudly if it moved.
// stdin: {fn, args} per line; stdout: {out} per line.
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const read = (file) => readFileSync(repo + 'src/renderer/src/' + file, 'utf8')

// WhoPicker.tsx: when the "open now" group shows under a search.
const who = read('prompt/WhoPicker.tsx')
const shown = /acts !== undefined && (\(!query\.trim\(\) \|\| 'open now'\.startsWith\(query\.trim\(\)\.toLowerCase\(\)\)\))/.exec(who)
if (!shown) throw new Error('WhoPicker.tsx: the open-now test moved; update parity/oracle/entries.mjs')
const openNowShown = new Function('query', `return ${shown[1]}`)

// RosterPanel.tsx · toggle: a row of another workspace is refused, in these words.
const roster = read('RosterPanel.tsx')
const toggle = /const toggle = \(row: Row\): void => \{\s*if \((.+?)\) \{\s*setToast\(\{\s*tone: 'warn',\s*text: (`[^`]*`),/s.exec(roster)
if (!toggle) throw new Error('RosterPanel.tsx: toggle moved; update parity/oracle/entries.mjs')
const clip = new Function('activeWorkspaceId', 'row', `return (${toggle[1]}) ? ${toggle[2]} : null`)

const fns = {
  openNowShown: (query) => openNowShown(query),
  // active "" is the port's null (nothing loaded).
  clipRefusal: (active, workspaceId, name, workspaceName) => clip(active === '' ? null : active, { workspaceId, name, workspaceName })
}

const rl = createInterface({ input: process.stdin })
for await (const line of rl) {
  if (!line.trim()) continue
  const { fn, args } = JSON.parse(line)
  process.stdout.write(JSON.stringify({ out: fns[fn](...args) ?? null }) + '\n')
}
