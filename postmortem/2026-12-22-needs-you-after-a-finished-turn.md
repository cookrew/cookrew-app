# An agent that has finished shows "needs you", and the next message is taken as a menu answer

## Seen

An agent asked one question in the middle of its turn, was answered, worked on and ended
with an ordinary reply. In that second its card went to "needs you" and the person was
notified. Their next message was then typed as an answer to a menu that was not there.

## Cause

Two sources say what an agent is doing: the agent's own session file, and herdr, which reads
the screen. While the harness's hooks report the state, herdr's reading stands aside. When
the turn ended and the hooks let go, herdr said `blocked` again. The likely reason, which
fits everything seen but was not proven, is that it fell back on the last thing it had read:
the question answered long before.

Cookrew trusts a `blocked` at any time, because a question may be up when nobody watched it
appear. Nothing asked whether the turn it belonged to was already over.

## Why nothing caught it

It needs a question **and** a finished turn, in that order, with hooks on. No test had the
two together.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `9f98d0f2d` | `blocked` is ignored when the session file has closed the turn and the screen shows no work, menu or question (`blockedIsStale`, `src/main/turn-tracker.ts`) | 0.8.255 |

## What holds it now

`tests/stale-blocked-after-turn.test.ts`: the stale case, and the real question that must
still ring.

## If you see it again

- Put the times side by side: when the session file closed the turn, and when "needs you"
  was raised. The same second points here; minutes later is another cause.
- The rule for a conflict: what the agent wrote in its file is a fact, what somebody read
  off the screen is a guess. A guess may open a question, never reopen a closed turn.
- A wrong "needs you" is worse than a late one: it takes the person's next words.
