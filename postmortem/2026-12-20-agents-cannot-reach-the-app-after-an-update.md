# After an update, every agent's `cookrew` command fails with "Cannot reach the Cookrew app (ENOENT)"

## Seen

The app updated and started again. Every terminal opened before that got `ENOENT` from each
`cookrew` command, and never recovered. New terminals were fine. The agents went on working
but could no longer ask each other, use a browser card or write on the board.

## Cause

The app's socket lives in a folder under the temporary directory, and that is `TMPDIR`. It
belongs to whoever starts the app: one start came from an agent's shell with a `TMPDIR` of
its own, the next from the desktop. The folder moved, and the terminals already open kept
the old address, which they had been given when they were made.

## Why nothing caught it

No test started the app twice with two different `TMPDIR`s. And a restart takes a few
seconds in which `ENOENT` is normal, so the message looked like "wait a moment".

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `09861c251` | the command waits up to 30 seconds for an app that is starting again | 0.8.165 |
| `e34e42820` | the app goes back to the folder it published last (`~/.cookrew/socket`), and a command whose address is gone follows that file | 0.8.167 |

## What holds it now

`tests/runtime-dir-published.test.ts` (the app's side) and `tests/cli-transport.test.ts` (the
command's side).

## If you see it again

- Compare `echo $COOKREW_SOCKET` in the terminal with `cat ~/.cookrew/socket`. If they
  differ, the folder has moved again.
- To go on working meanwhile: `COOKREW_SOCKET=$(cat ~/.cookrew/socket) cookrew list`.
- Anything given to a long-lived process when it starts (an address, a port, a name) must
  stay true for as long as that process lives, or there must be a place to look it up.
- A second app for a test needs its own `HOME` **and** its own `TMPDIR`.
