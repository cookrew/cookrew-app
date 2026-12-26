# The same machine is a different app from each device

## Seen

A thing done on the desktop's own window was missing, or went another way, on a phone, in the
console or in a machine entered from another window; and the other way round. Found together:

- a member's room on the desktop heard none of its streams; a refusal read "… (400)" on a phone only;
- the window marked a reply read only as "the latest", from another store than every device's;
- twenty-four of the owner's sheets (launch settings, the endpoint, shared keys …) stood on its window alone;
- from 0.8.330, a card payment started at the machine's own window opened no page;
- a device's bar read the event log once and never followed it: no new artifact, read mark or toast.

## Cause

1. Two surfaces for one machine: its window asked a channel per operation, every other device
   the HTTP API. 151 operations were written twice (45 still are, each with its reason in the ledger).
2. Six places made a machine's app by hand, each setting the hooks its author remembered.
3. A capability a source lacks hides its row. So a missing route looked like a decision.
4. A channel did more than answer: `serve:checkout` opened Stripe's page for the window, which
   opened none itself. Its route opens nothing, so once the window asked the route nobody did.
5. Two feeds, named apart. The window is told `event:new` on its link, a device `event` on its
   stream, and the app read the first name only. Channels left registered kept tests green.

## Why nothing caught it

A test drew one way in. Nothing in the types says a channel and a route agree, a hook set for
one store is set for the others, or an event told on one feed is told on the other.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `97bcb76c9` | one constructor for a machine's app (`Host.Stand`), and a table of ways in | 0.8.330 |
| `f8fcebbf8` `9e7fab9d3` `2009349de` | the window asks the HTTP API too, through its own door; a ledger of operations; a scan for hooks set outside `Host.Wire` | 0.8.330 |
| `e6d540f10` `8304c8c22` | turns and the exact read mark, and the window's own sheets, for every door | 0.8.332 |
| `5955f0fb4` `31c2c042f` `d92452040` | a refusal reads one way; a payment's page opens where the person is; the 131 channels the window no longer asks are gone | 0.8.340 |
| `c64c84220` | a device is told the event log's rows, a Magpie switch and a moved door as they happen | 0.8.344 |

## What holds it now

- `native/core/source/ledger_test.go`, `channels_test.go`: an operation on one side or on
  both fails; so does a channel main registers that the window never asks.
- `native/core/source/feed_test.go`: a change one feed carries and the other does not fails.
- `native/app/session_test.go`, `session_wiring_test.go`: a hook handed to one way in only,
  or set outside `Host.Wire`, fails; so does a store made by hand.
- `native/core/daemon/own_door_e2e_test.go`, `exact_read_e2e_test.go`, `feed_e2e_test.go`: on
  a real daemon the window and a paired device say and hear the same; what differs is listed.
- `tests/owner-routes.test.ts`, `owner-told-stream.test.ts`, `native/app/import_gate_card_test.go`.

Not covered: nothing ran on macOS or on a phone by hand. A sealed session is the relay's to
make: the sealed routes are compared in `tests/owner-routes.test.ts`, not on a real daemon.

## If you see it again

- A row on one device and not another: is its interface in `source.Shared`, or its read refused?
- One answer worded two ways: two implementations again. Run the ledger test.
- A hook that works in one window: it was set beside `Stand`. The wiring test names the line.
- The window did it and no longer does: a removed handler did it besides answering.
- It updates by itself on one device only: one feed is not told. Run `feed_test.go`.
