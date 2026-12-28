# Got it on a reply showed "Cleared … Undo", and the reply came back each time

## Seen

On a phone, 2026-12-29: Got it on four agents' replies, one to four days old. Each folded to its
"Cleared" line, and stood unread again some seconds later, with no message. Other agents' replies
cleared as they should.

## Cause

1. A read is kept only for a finished reply (`POST /reply-seen`). Whether a Claude agent's last turn
   is finished was read from the turn's own bytes, and not at all past 8 MiB: "not known", said as
   "open", for good. The four turns were 8, 12, 21 and 67 MiB long, one goal or one QA round each,
   and all four had ended with `end_turn`. The app holds a refused read for 20 seconds, then shows
   the reply again without a word.
2. The same refusal met a turn cut off with its process: its transcript has no end and never gets one.

## Why nothing caught it

A test held the cap as it was: "unknown reads as open". It was chosen as the careful direction when
the answer only refreshed a card; reads came to depend on it later. No trial had a turn that long.

## Fix

| what it does | where |
| --- | --- |
| a turn past the cap is judged by the last 256 KB of its transcript | `src/main/stream-finality.ts` |
| a reply with no end is taken as read once its agent rests | `src/main/mobile-api.ts` |

Both are the daemon's: an older app or phone is served by them as it is.

## What holds it now

`tests/stream-finality.test.ts` ("past the cap") and `tests/stream-adapters.test.ts` ("a turn cut off
with its process"). Neither covers the app's silence when a read is refused for another reason.

## If you see it again

The first line of `~/.cookrew/stream-turns/<agent id>.jsonl` says `tailFinal`. False for an agent at
rest means the daemon does not know that its last turn ended: look at the end of its transcript.
