# A room member's stream could carry the owner's frames

## Seen

Nobody reported it; a security read of a later change found it. A room member reads
`/api/events` as the owner's own stream with frames dropped by name: the room's canvas and its
cards pass, every store change of the other workspaces and the rest of what is the owner's do
not. From 0.8.397 a request could ask for that stream compressed by a header of its own. A
member's request that carried it got a compressed stream, and every frame of it.

Measured in the room's test harness, through the server's own `handle`, on the source before the
fix: after a change in another workspace of the owner, a plain member stream is written 0
bytes; one asked with the header is written 154, compressed. Frames sent only to the owner's
own pairing were never sent to a member either way. Whether any member ever asked so is not
known.

## Cause

1. The filter (`memberStreamOnly`, `src/main/mobile-server.ts`) wraps the response's `write` and
   reads each piece as text. It dropped a piece only when it could read a name that is not on
   its list. What it could not read, it wrote.
2. The member's view took `accept-encoding` off the request, so that frames stay plain. 0.8.397
   added a second way to ask for a compressed stream (`mobile-http.ts`, read by `startSse` for
   every stream it starts). Nothing took that one off a member's request.

## Why nothing caught it

- The header was added for one stream, the app's live view, and its tests asked for that stream.
  The writer it changed starts every event stream of the machine.
- The filter's test wrote plain frames. No test asked for a member's stream in another encoding.
- The review of the header's change read who compresses. It did not ask who reads a stream's
  bytes after the writer.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `fd350d67d` | both ways of asking are taken off a member's request; the filter writes one whole frame whose name is on its list, or a comment, and nothing else | 0.8.408 |

Not done yet: whether a stream is compressed should be said by its route, not by a request's
header. Until then the header is honoured on every stream but a member's.

## What holds it now

`tests/room-routes.test.ts`, under "the member's live stream": a member's stream asked for in
each way is plain and holds only names on the list after a change elsewhere; and the filter
writes nothing it cannot read as one frame (compressed bytes, two frames in one piece, a frame
with no name). It does not cover a new stream that filters in another place.

## If you see it again

A filter over an answer's bytes fails open the day the answer's encoding changes. Look for who
wraps a response's `write` and who deletes `accept-encoding` (`git grep -n "response.write = "`,
`git grep -n "accept-encoding"`), and make each write only what it can read. Before adding a
way to change how an answer is encoded, list every reader of that answer.
