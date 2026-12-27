# The registry bundle test went red, over its size, after a few small fixes

## Seen

Since 0.8.393 the check of `main` is red in `tests/registry-bundle.test.ts` ("fits one ConfigMap
with room to grow"): the minified bundle was 1,000,263 bytes against a budget of 1,000,000. Every
run after it is red in the same test, whatever was pushed. The release was made all the same: a
test does not hold one.

Beside it, and seen by nobody: three modules of the boards (`note-site/board.mjs`, `five.mjs`,
`swarm.mjs`) changed in 0.8.393 and their copies inside `registry/src/assets-bundle.ts` did not.
It is the second time: in 0.8.373 the page (`note-site/page.html`) changed without its copy.

## Cause

1. The bundle had about 600 bytes of room. Five commits of one day, each adding a few lines to
   the registry or to a module it carries, took it over. Nobody had read the number since the
   budget was set.
2. `assets-bundle.ts` is generated and committed. `npm run registry:build` makes it again, so a
   deployed registry carries fresh copies; a test, a type-check and the size test read the
   committed one. A source changed without `npm run registry:assets` leaves them on old bytes.
3. What filled the bundle, of 1,001,870 bytes: the assets 282,843 (the nine modules with every
   comment, the scripts without), the pages' shell 59,157, and 56,427 bytes of the desktop
   daemon's harness code, which comes in through `src/main/preset-scrub.ts` for `--seed` alone.

## Why nothing caught it

- The size test says nothing while there is room: 600 bytes of room was as green as 60,000.
- A push to dev runs `vitest related`, which picks a test by what it imports. The size test builds
  the registry in a child process and imported none of it: no change to the registry ever ran it
  on dev. It went red on main, three releases in a row, after each was made.
- The freshness test held one asset of 26, the page of 0.8.373.

## Fix

The modules lose their comments and blank lines on the way in, as the scripts did
(`scripts/registry-assets.mjs` · `shipped`): one cut for both, of what stands between two tokens
only, and the result is read again and has to be the same program. The bundle is made again:
1,001,870 → 991,956 bytes. The freshness test holds every asset.

The same day, the harness code: the seed presets are a command of their own
(`npm run registry:seed`, `registry/src/seed-main.ts`), and the registry no longer imports the
publish scrubber. 993,019 → 931,686 bytes; of the daemon the bundle carries one module, 745 bytes.
`--seed` on the registry says where it went and exits.

## What holds it now

- `tests/registry-assets-fresh.test.ts`: every asset of the committed bundle is its source as it
  stands, and the test names the stale ones; the cut keeps a template's text and a line's end.
- `tests/registry-bundle.test.ts`: the budget, as before; and the daemon's modules in the bundle,
  by name, so a new one is seen when it comes in and not when the budget is met.
- `tests/registry-seed.test.ts`: the seeds are still published for real, by the command.
- Both name the bundle's entry in an import that is never called, so a push to dev that changes
  the registry, or a module it also runs as code, runs them.

Not covered: a page, a page's script or a module that is only served (`host-kit`,
`host-blackjack`) changed alone is held on main only. The size test still does not say how much
room is left (68,314 bytes once the harness code was out). The list of names holds `src/main/`
alone: `src/shared/` (25 files, 28,619 bytes) and the relay (22,211) grow unseen until the budget.

## If you see it again

- Red on the budget: build with `--metafile` and read the largest inputs before raising the
  number (the test writes one beside its bundle).
- Red on the list of daemon modules: an import brought them. Read what each costs in the meta
  file; add the name to the test when it is meant, and move what a command alone needs out of the
  registry's entry, as the seeds were.
- Red on freshness: `npm run registry:assets`, and commit the file with the change.
