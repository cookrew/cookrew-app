# A phone beside its computer is still on the relay: no direct line ever opens

## Seen

Every live view a phone had of a computer rode the relay, on the same Wi-Fi too. Of the
173 five-second reports remote viewers left from 12-25 to 12-27 (`cast-stats.jsonl`), 173 say
`relay` and none `link`, `stun` or `turn`. A round trip through the relay took about 0.5 s
and pictures came at 2 a second, where the direct line had given 16 a second and 53 ms from
a press to its picture.

The computer saw the knocks arrive: `/api/health` · `routes` counted `POST /api/rtc/offer`
three times for a session, each answered in under a millisecond. An answer that holds
candidates takes tens of milliseconds at least.

## Cause

A direct line starts with a knock, `POST /api/rtc/offer`, sent inside the sealed session. The
machine answers it to its owner alone: the request must carry the key the device holds for
the machine, as every write must, and come out of a sealed session (`src/main/mobile-api.ts`).

Every other request of a session gets that key from the API's client
(`native/core/api` · `Client.Token`). The knock is built below that client
(`native/core/console/direct.go` · `knockThrough`) and went with no key, so the machine
refused each one with 401 before it made an answer. The client reads a refused knock as
"no line this time" and asks again later, for as long as the session lives.

The React client sent the key with its knock (`rtc-offer.ts`); the port to Go (12-21) did not.

## Why nothing caught it

- The Go test of the whole road, `TestASessionRidesTheMacsRealDirectLink`, runs against a
  stand-in machine (`native/parity/oracle/fake-mac.mjs`) whose gate asked for the sealed
  session only. The real gate has its own test (`tests/rtc-route.test.ts`), which does refuse
  a knock with no key. Each side was right against the other side's double.
- Nothing said "refused". A dial that fails drops its error (`seekDirect`), the machine's
  line about a link goes to an output nobody keeps, and no screen names the line a view rides.
- Nothing counted the viewers on a direct line. The reports had said `relay` for days.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| this one | the knock carries the key the device holds for the machine, and is sent inside the code-sealed session or not at all | the release after 0.8.371 |

## What holds it now

- `native/core/console/direct_rtc_test.go` · `TestASessionRidesTheMacsRealDirectLink`: the
  stand-in's gate is the machine's rule now (keyed, then sealed), and every knock it saw is
  checked for both. With no key the link never opens and the test times out.
- `native/core/console/code_sealed_test.go` · `TestAKnockNeverGoesPlain`: with no sealed
  session to be had, the knock is not sent.
- Not covered: the gate is written twice, in the route and in the stand-in. A rule added to
  one has to be added to the other. And no test dials between two real devices.

## If you see it again

- `routes` in `/api/health`: `POST /api/rtc/offer` with a longest answer under a few
  milliseconds was refused at the gate. Answered and still no line: the path between the two
  devices (another network, a network that keeps its devices apart, a firewall).
- `line` in `cast-stats.jsonl` says which line each viewer rode.
