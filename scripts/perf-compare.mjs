#!/usr/bin/env node
// NIGHT AND THE NIGHTS BEFORE: what moved, in lines. It holds nothing.
// One JSON line per measurement in a COOKREW_PERF_REPORT file (tests/perf/perf-harness.ts).
//
//   node scripts/perf-compare.mjs <tonight.jsonl> <earlier.jsonl>...
//
// A measurement moved when its p50 is over 1.5 times its median over the earlier
// files, after the runner's own speed is divided out (the median ratio of all
// measurements), and at least half a millisecond over it. Without that floor 18 of the
// 36 nights to 2026-12-25 named something, most of it differences under 0.3 ms;
// with it, 3 did. What a small number may cost is held by its budget (tests/perf).
// It is a report: once the files are read it exits 0.

import { readFileSync } from 'node:fs'

const NL = String.fromCharCode(10)

/** name -> the measurement, of one report file; the last line of a name wins. */
export function readReport(text) {
  const one = new Map()
  for (const line of text.split(NL)) {
    const s = line.trim()
    if (!s) continue
    let o
    try { o = JSON.parse(s) } catch { continue }
    if (typeof o.name === 'string' && typeof o.p50 === 'number') one.set(o.name, o)
  }
  return one
}

export function median(xs) {
  const s = [...xs].sort((a, b) => a - b)
  if (s.length === 0) return null
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** A smaller difference than this is the runner's, whatever multiple it makes (ms). */
export const FLOOR_MS = 0.5

/** What moved tonight, worst first: [{ name, ratio, base, now }]. Empty when in line. */
export function compare(today, earlier, over = 1.5) {
  const names = [...today.keys()].filter((n) => earlier.length > 0 && earlier.every((e) => e.has(n)))
  const base = new Map()
  const raw = []
  for (const n of names) {
    const b = median(earlier.map((e) => e.get(n).p50))
    if (b === null || b <= 0) continue
    base.set(n, b)
    raw.push([n, today.get(n).p50 / b])
  }
  // How much slower or faster this runner was tonight, from every measurement it ran.
  const speed = median(raw.map(([, r]) => r)) ?? 1
  const moved = []
  for (const [n, r] of raw) {
    const ratio = r / speed
    if (ratio > over && today.get(n).p50 - base.get(n) >= FLOOR_MS) moved.push({ name: n, ratio, base: base.get(n), now: today.get(n).p50 })
  }
  return moved.sort((a, b) => b.ratio - a.ratio)
}

// As a script: the first file is tonight's, the rest are the nights before.
if (process.argv[1]?.endsWith('perf-compare.mjs')) {
  const files = process.argv.slice(2)
  const read = (f) => readReport(readFileSync(f, 'utf8'))
  const [today, ...earlier] = files.map(read)
  if (!today || earlier.length === 0) console.log('perf-compare: tonight alone, nothing to compare with yet')
  else {
    const moved = compare(today, earlier)
    console.log(`perf-compare: ${moved.length === 0 ? 'in line with' : `${moved.length} above`} the ${earlier.length} night(s) before`)
    for (const m of moved) console.log(`  ${m.name}: p50 ${m.now.toFixed(2)}ms, ${m.ratio.toFixed(2)}x its median ${m.base.toFixed(2)}ms`)
  }
}
