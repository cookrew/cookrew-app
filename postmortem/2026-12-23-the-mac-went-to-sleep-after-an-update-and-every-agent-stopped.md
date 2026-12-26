# The Mac went to sleep right after an update, and every agent stood still until it was woken

## Seen

On a Mac nobody was at, with the usual energy settings (the system sleeps a minute after it is
idle), the Mac entered idle sleep within 45 s of an update's restart of the app, three times
within 10 s: 2026-12-23 22:15, 12-24 09:46, 12-24 18:07, 12-27 02:28. They are that Mac's only
idle sleeps in a week of 100 updates. Asleep, it woke for 45 s every quarter of an hour (a dark wake): agents ran for those
seconds only, and a phone lost the computer, until somebody touched it.

## Cause

The daemon holds the Mac awake for as long as it lives (`electron-shim.ts` · `powerSaveBlocker`:
a `caffeinate -i -w <its pid>`; `mobile-server.ts` takes one as it starts). A restart ends the
old daemon, and its hold with it, a second or more before the new daemon takes its own. For
that moment the power log says `No Assertions`, and with nobody at the desk the system decides
to sleep. The new daemon's hold does not call that off: on 12-27 it was taken 2 s after the old
one ended, and the Mac still slept 43 s later.

Most restarts are not followed by sleep because something else holds the Mac at that moment (a
harness's own `caffeinate` while a turn runs, another app) or somebody is at the desk.

## Why nothing caught it

No test sees a power assertion, and no trial is made with nobody at the desk and nothing else
running. An update's own check, that the app is back and answers, passes: the Mac sleeps after
it. It shows in the power log alone, and to whoever finds the agents where they were hours ago.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `c70267da9` | the relaunch script (`RelaunchAfter`: an update's restart, and `app.relaunch`'s) asks for a hold of 120 s while the old app still runs | 0.8.370 |

The script outside the app that updates a development Mac had the same gap. It now takes a hold
before it asks the app to quit; it is not in this repository.

## What holds it now

`TestRelaunchHoldsTheMacAwakeFromBeforeTheExit` (`native/core/update`): the hold is asked for
while the app still runs, for the system and not the display, for the seconds named.
`TestRelaunchAfterExit` runs with a hold that lasts, so a relaunch that waits for it fails.
Neither sees the assertion itself.

Not covered: a daemon restarted without its app (a crash and a respawn), where the same gap
opens; a quit and a start by hand; Windows and Linux, where the daemon takes no hold at all.
Whether the hold, taken in time, does keep an unattended Mac awake through a restart has been
seen on no such night yet.

## If you see it again

`pmset -g log | grep "Entering Sleep"`: an `Idle Sleep` within a minute of a restart is this.
`pmset -g assertions` names who holds the Mac now. A hold has to overlap the old daemon's: one
taken after its end is too late, however soon.
