# Everything sent to another computer takes 15 s or more after its screen was opened on a card

## Seen

After a card of another computer's screen had been watched for a while, every call this
computer made to that one was slow or timed out: its model list took 16 to 20 s, a file
listing 40 s, and the card itself said "the device did not answer in 15 s" for good. The
other direction was fine. Restarting the app here cured it for some minutes. The picture,
when there was one, came at 1.4 frames a second.

## Cause

The card had a live-view client of its own in the daemon (`machine-screen-device.ts`,
`machine-cast-line.ts`, 0.8.312 to 0.8.324), beside the one every viewer uses
(`native/core/source/bridge_line.go`).

1. A card gives a device 15 s to open and then asks again. The first attempt was still
   running; when both finished, the later one overwrote the field that held the line, and the
   other line was never closed. Each such line went on receiving whole JPEGs it threw away.
2. It never said a picture had been painted, so the far end sent it one every 2.5 s, for as
   long as the session lived, up to the eight lines a machine allows.
3. All calls between two computers share one sealed session, in order. A few hundred KB/s of
   unread pictures on a relayed line left everything else waiting behind them.

## Why nothing caught it

The tests opened the card on a line that answered in milliseconds, so two attempts never
overlapped. Nothing measured what a card leaves open at the far end after it gives up, and
nothing watched how long an ordinary call takes while a view is streaming.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| 7a95e9ccd | the next ask joins the attempt under way; an ask is given 30 s | 0.8.325 |
| 942f0766c | the second client is deleted: the card is a way into that computer, where the one client draws its screen | the release after |
| this one | the far end lets go of a viewer sent pictures for 30 s that never said one was painted | the release after |

## What holds it now

- `native/app/machine_screen_test.go` · `TestAMachineScreenCardIsAWayInOnEverySource`: on every
  way in the card dials no line.
- `tests/headless-browser-command.test.ts`: no device is asked of the daemon for such a card.
- `tests/socket-bridge-resume.test.ts`: a viewer that never answers is let go, in any client.

## Still open

- One sealed session carries pictures and everything else in one order: a bulk stream can
  starve small calls. Computers reach each other through the relay only; phones and the
  console also have a direct line (`native/core/console/direct.go`).
