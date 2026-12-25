# A new computer is signed in, and never sees the other computers

## Seen

A Windows PC was signed in to the account. No pairing prompt came up on it, it stayed unread on
the account's other computers, and it read none of them. The account listed it all the while.

## Cause

Faults that hid each other.

- cookrew.dev lets a computer into the others once it has made one proof: the account password or
  a passkey. A sign-in that typed the password was not counted as that proof when its second step
  was set up or put off in the same sign-in, or was a yes on another computer. A browser's sign-in
  had been counted since 12-04; a computer's had not. The computer was then asked for a password
  it had just typed.
- The line that asks for the proof was drawn on the devices stop only. The dock replaced that
  stop, and nothing led there any more, so the line was never seen.

- A computer was listed for the others only by filing its signed card of addresses, and a card
  needs a certificate, which `openssl` makes. An ordinary Windows PC has no `openssl`: no card,
  so nothing was filed, and nothing said so. It was online, on the account, in nobody's list.
- Beside it: one address in no private network made the registry refuse a whole card. VPN and proxy
  adapters are left out by the names they have on a Mac; on Windows they have others.

## Why nothing caught it

The tests of the devices stop turn the dock off, so the line was found where no person can go. No
test signed a second computer in the way a person does and then asked whether the two had met.
GitHub's Windows runners come with `openssl`, and have no VPN.

## Fix

First in the release after 0.8.318, and in the registry deployed the same day:

- the registry trusts a computer from a sign-in that made the proof (`registry/src/auth-finish.ts`);
- it takes its keys for the others right after the sign-in (`src/main/index.ts`);
- a computer with no card files itself without one (`src/main/reach.ts`), and one that holds its
  line is listed by the registry, which mends the builds already installed
  (`registry/src/v2-canvas-relay.ts`);
- a computer whose addresses are refused is still filed, without them, and the registry's log says
  which address and why (`registry/src/v2-routes.ts`); such an address is no longer sent
  (`src/main/reach-slots.ts`);
- the line stands on the crew's page (`native/app/m17_trust_row.go`);
- comparing six words is a button in Account, Devices, and no longer a sheet at first contact. The
  sheet gated nothing.

## What holds it now

- `scripts/pair-at-sign-in-e2e.ts`: two real daemons and a real registry, on Windows, beside each
  release (`.github/workflows/windows-boot.yml`). Before the fix neither met the other.
- `tests/console-sign-in-pass.test.ts`, "a computer is paired with the others by its sign-in".
- `TestM17ProofIsAskedOnTheCrewsPage`.
- `tests/reach.test.ts`, "with no certificate is listed all the same"; `tests/registry-fleet.test.ts`,
  "listed once it holds its line"; `tests/reach-slots.test.ts`; in `tests/registry-v2-reach.test.ts` "still listed for the others".

## If you see it again

- `seal-pins.json` in the state folder says which computers this one has met (`seen`), and
  `machine-keys.json` which it can enter. Neither there: it was never let in.
- A sign-in by a provider alone, or by a code, still owes the proof. The line must be on screen.
- When a page is retired, look for what was drawn only on it.
