# "context deadline exceeded" on the phone since two more computers were connected

## Seen

A prompt sent from the phone app over the relay came back as `Not sent: Post "https://…/raw":
context deadline exceeded`, many times in a day, with an empty LIVE view above it. The computer
itself answered in 2 ms on loopback. It began within the hour after two more computers of the
account were connected to its Magpie.

## Cause

1. Magpie asks each source for its model list every few seconds and means it to be cheap: the
   list has an ETag, and an unchanged one is a 304 of no bytes. The forwarder onto the seal
   (`src/main/magpie-remote/forward.ts`) let only named headers through and `if-none-match` was
   not one, so every ask brought the whole list.
2. Since 75503ab9e a computer's list comes without what it got from other computers, dropped at
   the asking end, after the download. A computer with nothing of its own then gives an empty list,
   which Magpie takes for a failure and asks for again at once: every 8 s, the whole list each time, up to
   416 times an hour.
3. All of it crosses the relay, on a home line that carried about 100 KB/s at the time. A
   phone's request waits in the same line.

The version installed there (0.8.323) also still had the forgotten screen lines of
[2026-12-25](2026-12-25-everything-to-another-computer-slow-after-opening-its-screen.md), which
fill the same line. How much of the traffic each of the two was has not been measured apart.

**Corrected after the fix was live (0.8.330).** The lists were asked for without end, but they were
probably not most of the bytes. With the fix on, 12 asks a minute cost next to nothing on the relay,
and what still comes is bursts of 4 to 6 MB: model requests of 4.4 MB from another computer that uses
this one's Magpie, each handed to Magpie as its burst ends. The bursts seen before the fix have that
shape too, and do not keep the 8 s beat of the asks. So the cause above is a real waste that is gone,
and not shown to be what timed the phone out.

## Why nothing caught it

The tests looked at what a list says, never at how often or how large it crosses. The two-Magpie
test has lists of four models, where a whole one costs nothing.

## Fix

The last whole list is kept at the asking end (`src/main/magpie-remote/list-keeper.ts`), and the
other computer is asked only whether it still holds. One that sends it whole all the same (an
older Cookrew, or a list that changes all the time) is asked less and less often, down to every
10 minutes. The phone says a send with no answer in words, and that it may have arrived.

Found while checking the fix on the machine: after two restarts nothing listened on the forwarder's
port (3428), so other computers' Magpies could not be reached at all, and the repeated lists were
gone for that reason and not because of the fix. The port was taken at the start (the FTP door,
which has a fixed port too, had moved to a free one) and was tried once only. It is now tried every
3 s until it is free (`src/main/magpie-remote/setup.ts` · `keepTrying`). Which process held it was
not seen; the Cookrew being replaced is the likely one.

## What holds it now

- `tests/magpie-remote-sealed.test.ts` · "B's model list asked for over and over".
- `tests/magpie-remote-auto.test.ts` · "takes the forwarder's port once the program holding it lets go".
- `native/app/send_words_test.go` · `TestASendWithNoAnswerIsSaidInWords`.

## Still open

- Bulk and small requests share the relay line in the order they came: a large model request from
  another computer still goes ahead of a phone's prompt. This is the first suspect if it is seen again;
  how long a prompt waits behind one has not been measured.
- The 304 needs this version at both ends; until the other computer has it, the longer waits hold.
