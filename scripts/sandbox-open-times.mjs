#!/usr/bin/env node
// HOW LONG CLOUD SANDBOXES TAKE TO OPEN, from the registry's order file
// (data/cloud-sandboxes.json), and the setup deadline the rule makes of it
// (shared/cloud.ts · SANDBOX_SETUP_FOR_MS: max(median × 3, p95 × 1.5)).
//
//   node scripts/sandbox-open-times.mjs <cloud-sandboxes.json> [--json]
//
// An open is readyAt − startedAt (the order taken to its agent started), kept by
// the registry since 2026-12-20. Orders from before then have no readyAt: a ready
// one's updatedAt − createdAt is used for it, marked "estimated". Each step's
// median comes from the boot's own times (order.boot, state.json `took`).
// Read-only: it reads one file and prints.
import { readFileSync } from 'node:fs'

const [file, flag] = process.argv.slice(2)
if (!file) {
  console.error('usage: node scripts/sandbox-open-times.mjs <cloud-sandboxes.json> [--json]')
  process.exit(2)
}
const text = readFileSync(file, 'utf8')
const { orders = [] } = JSON.parse(text.slice(text.indexOf('{')))

/** The q-quantile, nearest rank (p95 of 20 is the 19th), of numbers; null for none. */
const quantile = (values, q) => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]
}

const opens = []
for (const o of orders) {
  if (typeof o.readyAt === 'number') opens.push({ id: o.id, ms: o.readyAt - (o.startedAt ?? o.createdAt), estimated: o.startedAt === undefined })
  else if (o.state === 'ready') opens.push({ id: o.id, ms: o.updatedAt - o.createdAt, estimated: true })
}
const ms = opens.map((o) => o.ms)
const median = quantile(ms, 0.5)
const p95 = quantile(ms, 0.95)
const steps = {}
for (const step of ['start', 'join', 'models', 'workspace', 'agent']) {
  const took = orders.flatMap((o) => (o.boot && typeof o.boot[step] === 'number' ? [o.boot[step]] : []))
  steps[step] = { n: took.length, median: quantile(took, 0.5), p95: quantile(took, 0.95) }
}
const vmUp = orders.flatMap((o) => (typeof o.codeAt === 'number' ? [o.codeAt - (o.startedAt ?? o.createdAt)] : []))
const late = orders.filter((o) => o.error && /did not finish setting up in time|stopped answering/.test(o.error)).length
const deadline = median === null ? null : Math.ceil(Math.max(median * 3, p95 * 1.5) / 1000) * 1000
const out = {
  orders: orders.length,
  opens: opens.length,
  estimated: opens.filter((o) => o.estimated).length,
  medianMs: median,
  p95Ms: p95,
  vmUpMs: { n: vmUp.length, median: quantile(vmUp, 0.5), p95: quantile(vmUp, 0.95) },
  steps,
  failedLate: late,
  ruleDeadlineMs: deadline
}
if (flag === '--json') {
  console.log(JSON.stringify(out, null, 2))
} else {
  const s = (v) => (v === null ? '—' : `${(v / 1000).toFixed(1)} s`)
  console.log(`${out.opens} opens of ${out.orders} orders (${out.estimated} estimated): median ${s(median)}, p95 ${s(p95)}`)
  console.log(`microVM up (${vmUp.length}): median ${s(out.vmUpMs.median)}, p95 ${s(out.vmUpMs.p95)}`)
  for (const [step, v] of Object.entries(steps)) console.log(`  ${step.padEnd(9)} n=${v.n} median ${s(v.median)} p95 ${s(v.p95)}`)
  console.log(`failed as too slow: ${late}`)
  console.log(`rule max(median × 3, p95 × 1.5): ${s(deadline)}${opens.length < 20 ? `  (only ${opens.length} opens: read it again when there are 20)` : ''}`)
}
