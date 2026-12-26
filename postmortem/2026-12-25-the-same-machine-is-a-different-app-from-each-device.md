# The same machine is a different app from each device

## Seen

A thing done on the desktop's own window was missing, or went another way, on a phone, in the
console or in a machine entered from another window; and the other way round. Found together:

- a member's room opened on the desktop heard none of its streams (404 on each);
- a secret was told, and a refusal worded ("… (400)" after it on a phone), in two ways;
- the window read an agent's turns from another store than every device, and could mark a
  reply read only as "the latest", not the one the person saw;
- twenty-four sheets (notifications, launch settings, the endpoint, shared keys …) stood on
  the machine's own window and nowhere else;
- from 0.8.330, a card payment started at the machine's own window opened no page.

## Cause

1. Two surfaces for one machine. Its own window asked a channel per operation; every other
   device asked the HTTP API. 151 operations were written twice (45 still are, each with its
   reason in the ledger; 136 have one implementation), and one side's change missed the other.
2. Six places made a machine's app by hand, each setting the hooks its author remembered.
3. A capability a source lacks hides its row. So a missing route looked like a decision.
4. A channel did more than answer: `serve:checkout` opened Stripe's page for the window, which
   opened none itself. Its route opens nothing, so once the window asked the route nobody did.

## Why nothing caught it

A test drew one way in. Nothing in the types says a channel and a route agree, or that a hook
set for one store is set for the others. A row that is not there raises no error. Channels
stayed registered unasked, and a test of the payment handler's text stayed green over no page.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `97bcb76c9` | one constructor for a machine's app (`Host.Stand`), and a table of ways in | 0.8.330 |
| `f8fcebbf8` `9e7fab9d3` `2009349de` | the window asks the HTTP API too, through its own door; a ledger of operations; a scan for hooks set outside `Host.Wire` | 0.8.330 |
| `e6d540f10` `8304c8c22` | turns and the exact read mark, and the window's own sheets, for every door | 0.8.332 |
| `5955f0fb4` `31c2c042f` `d92452040` | a refusal reads one way; a payment's page opens where the person is; the 131 channels the window no longer asks are gone | 0.8.340 |

## What holds it now

- `native/core/source/ledger_test.go`: an operation added on one side, or on both, fails.
- `native/core/source/channels_test.go`: a channel main registers and the window never asks fails.
- `native/app/session_test.go`, `session_wiring_test.go`: a hook handed to one way in only,
  or set outside `Host.Wire`, fails; so does a store made by hand.
- `native/core/daemon/own_door_e2e_test.go`, `exact_read_e2e_test.go`: on a real daemon the
  window and a paired device say the same, refusals word for word; what differs by design is listed.
- `tests/owner-routes.test.ts`, `tests/owner-door-gate.test.ts`: who may ask what.
- `native/app/import_gate_card_test.go`: the one page a payment may open, and that it opens.

Not covered: nothing ran on macOS or on a phone by hand. A sealed session is the relay's to
make: the sealed routes are compared in `tests/owner-routes.test.ts`, not on a real daemon.

## If you see it again

- A row on one device and not another: is its interface in `source.Shared`, or its read refused?
- One answer worded two ways: there are two implementations again. Run the ledger test.
- A hook that works in one window: it was set beside `Stand`. The wiring test names the line.
- Something the window did and no longer does: a removed handler did it besides answering.
