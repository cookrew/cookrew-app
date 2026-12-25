# After a restart the daemon takes gigabytes and half a core, and the whole computer slows down

## Seen

2026-12-25. Twenty minutes after the app updated itself, the daemon stood at 1.9 GB (peak
3.0 GB, later 4.1 GB) and 25 to 58% of a core, with event loop stalls of a second every
minute. Before the restart it had been quiet. The computer's load stayed at 30 to 50, which
also kept the app's own updater from installing anything, the fix included. One agent's
turns could no longer be followed from its file.

## Cause

1. One agent's session file had grown to 572 MB: many rounds of work in one session, with
   screenshots in it. Node holds no string longer than 536,870,888 characters.
2. `SessionTurnSync.reconcile` (`src/main/session-sync.ts`) reads only the appended bytes
   while a file grows. On first contact (every watched file after a restart), a shrink or a
   rotation, it read the whole file into one buffer and decoded it as one string.
3. For that file the decode threw. The catch reported it once and left the watch's state
   as it was, so the next poll took the file for a first contact again: 572 MB allocated,
   read and thrown away every 2 seconds, for as long as the daemon ran.

While the file grew past the limit under a running daemon nothing happened, because the
running daemon only read what was appended. The restart turned it on.

## Why nothing caught it

- No test or fixture has a session file anywhere near that size, and the longest one any
  check reads is a few megabytes.
- The failure was said once on the daemon's error stream, which nobody reads while the app
  runs. Nothing on a card or in the health answer said that a file could not be read.
- The same fault had been found a few hours earlier, in review, in a script that reads the
  same files. Nobody asked whether the daemon read them the same way.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `99d616354` | `feedSpans`: a session file is read and fed to the parser 32 MB at a time, each span cut at its last newline | 0.8.294 |
| `8837d1f0c` | a terminal's ledger (`TurnStore.readLines`): the same; this one was also read again on every call after it threw | 0.8.294 |
| `528599bed` `318687478` `4fb396666` | forking an agent, rewinding to a checkpoint, forking a saved team: read by lines in spans (`src/main/file-lines.ts`) | 0.8.294 |

On the computer where it happened, a fresh session for that agent ended it at once: its
new file was half a megabyte.

## What holds it now

- `tests/session-sync.test.ts`, "feeds a transcript longer than any string Node can hold":
  600 MB made up a span at a time, never in memory at once. The same for `file-lines`.
- Not covered: a single line longer than the limit (one record of half a gigabyte); the
  whole-file reads listed as "later" in those commits; and a parse that fails for another
  reason is still tried again on every poll.

## If you see it again

- A daemon at gigabytes and a steady share of a core with nobody working: take
  `GET /api/health/profile?ms=10000` on the daemon's own port. `tick → reconcile → readSpan`
  with `read`, `utf8Slice` and `FastBuffer` under it is this.
- List the session files by size. One near or past 512 MB is the trigger.
- A new reader of a file that only grows: by lines, in spans. Never `readFileSync(file,
  'utf8').split('\n')`.
