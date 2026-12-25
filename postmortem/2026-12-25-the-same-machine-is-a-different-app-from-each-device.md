# The same machine is a different app from each device

## Seen

A thing done on the desktop's own window was missing, or went another way, on a phone, in the
console, or in a machine entered from another machine's window; and the other way round. Each
was fixed where it was seen, and the next one appeared. Found together:

- a member's room opened on the desktop heard none of its streams (404 on each);
- a secret sealed from the window and from a phone was told, and refused, in two wordings;
- the window listed an agent's turns from one store and every device from another, and could
  mark a reply read only as "the latest", not the one the person saw;
- twenty-four sheets (notifications, launch settings, the agents' endpoint, shared keys …)
  stood on the machine's own window and nowhere else.

In the two days the fix took, five more hooks were set by hand and one more operation twice.

## Cause

1. Two surfaces for one machine. Its own window asked a channel per operation; every other
   device asked the HTTP API. 151 operations were written twice, and a change to one side
   was a change the other missed.
2. Six places made a machine's app by hand, each setting the hooks its author remembered.
3. A capability a source lacks hides its row. So a missing route looked like a decision.

## Why nothing caught it

A test drew one way in. Nothing in the types says a channel and a route agree, or that a hook
set for one store is set for the others. The row that was not there raised no error.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `97bcb76c9` | one constructor for a machine's app (`Host.Stand`), and a table of ways in | 0.8.330 |
| `f8fcebbf8` `0efb30dc3` | the machine's own window asks the HTTP API too, in process, through its own door | 0.8.330 |
| `9e7fab9d3` `2009349de` | a ledger of operations, and the sources read for a hook set outside `Host.Wire` | 0.8.330 |
| `e6d540f10` | an agent's turns and the exact read mark, one for every door | after 0.8.331 |
| `8304c8c22` | what only the machine's own window had: routes for every door of the owner's | after 0.8.331 |

136 operations have one implementation now. 45 are still on both sides, each with its reason
in the ledger: the live feed, a terminal's keys and screen, what is asked at the machine itself.

## What holds it now

- `native/core/source/ledger_test.go`: an operation added on one side, or on both, fails.
- `native/app/session_test.go`, `session_wiring_test.go`: a hook handed to one way in and not
  the others fails; so does one set outside `Host.Wire`, and a store made by hand.
- `native/core/daemon/own_door_e2e_test.go`, `exact_read_e2e_test.go`: on a real daemon, each
  shared operation says through the door what its channel says.
- `tests/owner-routes.test.ts`, `tests/owner-door-gate.test.ts`: who may ask what.

Not covered: nothing here ran on macOS or on a phone. The daemon's old channels are still
registered, held equal to their routes by the differential test until they are removed.

## If you see it again

- A row on one device and not another: is its interface in `source.Shared`, or its read refused?
- One answer worded two ways: there are two implementations again. Run the ledger test.
- A hook that works in one window: it was set beside `Stand`. The wiring test names the line.
