// The sandboxes on this host, running and paused, for template-prune.py: a build
// one of them booted from is never removed. Run where the e2b SDK is installed,
// with the host's E2B environment. Prints JSON; fails (and prints nothing) when
// the list cannot be read whole.
import { Sandbox } from 'e2b'

const pages = Sandbox.list({ query: { state: ['running', 'paused'] } })
const all = []
while (pages.hasNext) all.push(...(await pages.nextItems()))
const rows = all.map((s) => ({ sandboxId: s.sandboxId, templateId: s.templateId, startedAt: new Date(s.startedAt).toISOString() }))
if (rows.some((row) => typeof row.templateId !== 'string' || row.templateId === '')) throw new Error('a sandbox with no template')
process.stdout.write(JSON.stringify(rows) + '\n')
