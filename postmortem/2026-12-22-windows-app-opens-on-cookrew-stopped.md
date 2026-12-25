# On Windows the app opens on "Cookrew stopped", and Quit is the only button

## Seen

Every release from 0.8.0 (12-07) to 0.8.255 did this on an ordinary Windows account, on
every start. It was reported on 12-22. The CI jobs that start the app on Windows were green.

## Cause

The daemon takes a single-instance lock before it starts. On macOS and Linux the lock is a
symbolic link, and Windows got the same code. Windows lets only an elevated process, or one
under Developer Mode, create a link. On an ordinary account it fails with `EPERM`, which was
read as "another instance holds the lock", and the daemon left with an error.

## Why nothing caught it

GitHub's Windows runners are elevated. There the link is created, the app starts, and every
test passes. No test had the rights a person has.

A second mistake hid the first: any failure to take the lock was read as "already running",
so nothing named the right that was missing.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `ea7ce7bd0` | on Windows the lock is a plain file with the daemon's pid (`src/main/daemon/windows-lock.ts`) | 0.8.256 |

## What holds it now

`.github/workflows/windows-boot.yml`: on each release it installs the app, starts it with an
ordinary account's rights and Developer Mode off, runs a terminal, kills the app, and starts
it again over the lock that was left. It reports and holds nothing back.

`tests/windows-lock.test.ts` covers the lock file's own rules. It would **not** have caught
this: it runs elevated like everything else.

## If you see it again

- Try it with an ordinary account's rights: `runas /trustlevel:0x20000`, and Developer
  Mode off.
- Suspect whatever is allowed only to an administrator: links, protected folders, ports,
  services, machine-wide registry keys.
- When a start fails, say the error that happened, not the one that usually does.

## Reported again, 12-25

A Windows person met the same sheet ("exit status 1", Quit). The released 0.8.297 opened in
every case tried on windows-2022, windows-2025 and windows-11-arm: a new ordinary account, a
Chinese user name, a bare PATH, ports 8639 and 8643 reserved, a stale or foreign lock, and over
0.7.24 and 0.8.200. 0.8.200 itself failed every time, with this sheet. So: an old installer.

The sheet could not say so. It now names its version, what the daemon said last, and where the
latest version is. A version before 0.8.256 cannot be told: install the latest over it.

**That was wrong.** The person was on 0.8.297, saw no report page, and Quit did nothing. Two faults
of our own, on every Windows release, hid whatever stopped it:

- "Quit Cookrew" was wired beside the updater, which only the Mac has. On Windows and Linux it
  was nil, and the press did nothing.
- When `~/.cookrew` cannot be written, the daemon threw while loading (exit 1), and the report
  goes into that same folder, so there was no report page either: "exit status 1" and a dead button.

Now the daemon says which folder and why, as a refusal; so does a second instance. The boot check
makes the folder unwritable, reads the window, presses Quit, and starts the portable build too.

Lesson: a case that reproduces *a* sheet with the same words is not the person's case. Theirs had
no report page, and that difference named the cause.
