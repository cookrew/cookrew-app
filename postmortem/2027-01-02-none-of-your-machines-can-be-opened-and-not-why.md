# The console and the phone app said "None of your machines can be opened just now." and not why

## Seen

2027-01-02, first in CI's log: `TestAPhoneThatEntersSaysWhatRefusedIt` failed once in a first pass and
passed when run again alone, so the run was green. Run 1,500 times from a compiled test binary it
failed 13 times, always where a machine does not take the pass: the page said the sentence above and
"＋ New device", and nothing else.

Read from the code then: since 2026-12-19 the same page said that one sentence for every machine that
is switched off, signed out, out of date, or that refused this browser. A phone whose only computer
was asleep was told nothing to do.

## Cause

1. A machine's own words (`console.StandingOf`) were shown by the tiles of the Devices level. The
   level was removed; the page that stands while no machine can be gone into kept one sentence for
   them all, and rows only for sandboxes that stopped answering.
2. A pass not taken reached a person only as the notice of the app's own going in (the door). Two
   ask the machine, the level's read and the door. When the level's read was refused first the
   machine stood "blocked", the app went to no machine, and no notice came.

## Why nothing caught it

- The page that replaced the level had no test of the words the level had said.
- The one test that held a refusal passed 99 runs in 100: it depended on which of two goroutines
  was refused first. CI runs a failed test once more alone (`--retry-failed`), a pass there is
  green, and nobody is told. The failure stood only in the job's log.

## Fix

| what it does | where |
| --- | --- |
| the card lists each machine that cannot be gone into, with its own words; not one that the notice, the pairing banner or a dead sandbox's row speaks for | `native/app/console_why_not.go`, `console_pages.go` |
| the page scrolls under its bar: a card with a row for each machine is taller than a phone | `native/app/console_pages.go` |
| the door's refusal of a pass is the level's sentence, one copy | `native/core/console/runtime.go` |

## What holds it now

`native/app/console_why_not_test.go`: `TestTheLandingPageSaysWhyEachMachineCannotBeOpened` (the
console in a browser, a phone 390 and 320 wide; the level's read first, and the door first, each made
to happen by holding the door's answer), `TestConsoleWhyNot`, `TestTheLandingPageScrollsToItsLastMachine`.
`TestAPhoneThatEntersSaysWhatRefusedIt` failed 0 of 1,950 runs with the fix and 13 of 1,500 without.

Not covered: the same words in the dock, inside a machine; a live account on a real phone.

## If you see it again

A test that failed in a first pass and passed alone is named only in the job's log (the retry's
count). Before calling it load: `go test -c` the package once and run the test a few hundred times
(`-test.count`), three instances at once. Where two things ask one machine, make each come first in
a test: hold the answer until the other has asked.
