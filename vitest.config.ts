import { defineConfig } from 'vitest/config'
import { awaitTestSlot, testWorkers, WORKER_GUARD, yieldToAgents } from './scripts/heavy-slot.mjs'

/**
 * The suite is THIS tree's tests, and nobody else's.
 *
 * There was no config file at all, so vitest ran on its defaults — and its
 * default `include` is `**\/*.test.ts` from the root, which walks into
 * `.claude/worktrees/`. Every linked worktree carries a full copy of `tests/`,
 * so a root run executed every branch's suite at once: measured on this
 * machine, 55,705 tests in 536s with 20 failures, against 3,363 tests and 0
 * failures when the worktrees are left out.
 *
 * A note on the wall-clock, because the first number here was wrong and got
 * quoted onward. The scoped suite is 38s on an IDLE machine — not the 22s
 * originally claimed — and 349s when the fleet is busy enough to matter (load
 * 216 during a four-agent review round). It contains individual tests in the
 * 60-72s range against REAL session files, so a fast reading needs a quiet
 * machine to be true. 658s → 38s is the honest comparison, and a 17x claim
 * that reproduces beats a 24x one that does not.
 *
 * Three separate harms, and the speed was the least of them:
 *
 *   WRONG SIGNAL. Another branch's breakage failed YOUR run. Twenty of those
 *   twenty failures belonged to branches under review, not to dev, so "the
 *   suite is red" stopped being information about the tree you were in.
 *
 *   WRONG NUMBERS. Every "N green" this program has quoted — mine included —
 *   was counting other branches' trees, and the count moved whenever somebody
 *   else added or removed a worktree. A number that changes because a
 *   colleague started a branch is not a measurement.
 *
 *   REAL CONTENTION. The heaviest tests ran once per worktree, concurrently:
 *   fifteen copies of the 51 MB fold-async ledger writing and polling at the
 *   same time is what turned that test's 0.6s fold into a 60s timeout, which
 *   was then filed and re-filed as a flake in the test itself.
 *
 * Excluding them is not hiding anything: a worktree's tests belong to that
 * worktree, and running them there is the point of having one.
 */
// Whole-suite runs take a machine-wide turn (scripts/heavy-slot.mjs), every run
// drops to a background priority, and no run takes more than testWorkers(): left
// to its default a run takes every core but one, so four agents testing at once
// asked ten cores for 36 workers.
yieldToAgents()
const TEST_WORKERS = testWorkers()
await awaitTestSlot()

export default defineConfig({
  // The renderer's TSX compiles with the automatic runtime, the same as the
  // app build — so a component test needs no React import and matches how the
  // component is actually compiled in production.
  esbuild: { jsx: 'automatic' },
  test: {
    minWorkers: 1,
    maxWorkers: TEST_WORKERS,
    // Windows proves a secret's file private by asking PowerShell for its owner
    // and access list (src/main/windows-acl.ts): a few hundred ms to seconds a
    // start on a loaded runner, two per key written and one per key read. The
    // checks are the point, so they are given the time rather than skipped.
    // A shared runner can be three times slower than the last one (macOS, 12-25: 832 s for a
    // suite of 300, six limits of time broken, nothing wrong). There a test has longer, and only
    // a second failure counts, as for the native tests (native-test-shards.mjs · --retry-failed).
    ...(process.env.CI ? { retry: 1, testTimeout: 20_000 } : {}),
    ...(process.platform === 'win32' ? { testTimeout: 30_000, hookTimeout: 30_000 } : {}),
    // A fork exits when its run is killed, and dies of OOM at 2 GB rather than
    // growing to node's 4 GB default: scripts/test-worker-guard.mjs.
    setupFiles: WORKER_GUARD.setupFiles,
    poolOptions: { forks: { execArgv: WORKER_GUARD.execArgv } },
    // Sous's config is the developer's own ~/.cookrew/sous.json unless pinned:
    // a hosted Sous configured on this Mac (2026-12-07) turned the "no Ollama"
    // naming tests red here and nowhere else. A test that wants a hosted Sous
    // stubs one itself (vi.stubEnv wins over this).
    env: { COOKREW_SOUS_CONFIG: '/nonexistent/cookrew-test-sous.json' },
    // Only this tree's suite. Named explicitly rather than left to the default
    // root walk, so a new directory of fixtures cannot quietly join the run.
    // `.tsx` as well as `.ts`: the renderer's components are TSX, and a
    // component test that cannot be collected is a component nobody tests.
    // Still tests/ only — the point of naming this explicitly is that a new
    // directory of fixtures cannot quietly join the run, and that holds.
    // relay/test/ too: the canvas relay is its own package (relay/), and its
    // boundary and parity tests belong to the same suite as the registry's.
    // gateway/test/ the same way: the Cookrew Cloud model gateway (gateway/).
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx', 'relay/test/**/*.test.ts', 'gateway/test/**/*.test.ts'],
    exclude: [
      // Vitest's defaults are REPLACED, not merged, when `exclude` is set —
      // so node_modules has to be restated here or it comes back.
      '**/node_modules/**',
      '**/dist/**',
      '**/out/**',
      // The linked worktrees. Each is a checkout of this same repo, so its
      // tests/ mirrors ours and the default walk collected all of them.
      '**/.claude/worktrees/**'
    ]
  }
})
