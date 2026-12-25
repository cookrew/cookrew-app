# An agent that has finished shows "needs you", and the next message is taken as a menu answer

## Seen

An agent asked one question in the middle of its turn, was answered, worked on and ended
with an ordinary reply. In that second its card went to "needs you" and the person was
notified. Their next message was then typed as an answer to a menu that was not there.

12-25: the same look with no question in the turn at all. The closing reply was a numbered list
whose fourth point began "Yes, …". The card asked for the person until somebody wrote to it, and a
message that Cookrew held until the agent was at rest never went out. In four days this was 4 of
2,792 final replies.

## Cause

1. **A stale word.** Two sources say what an agent is doing: the agent's own session file, and herdr, which reads
the screen. While the harness's hooks report the state, herdr's reading stands aside. When
the turn ended and the hooks let go, herdr said `blocked` again. The likely reason, which
fits everything seen but was not proven, is that it fell back on the last thing it had read:
the question answered long before.

Cookrew trusts a `blocked` at any time, because a question may be up when nobody watched it
appear. Nothing asked whether the turn it belonged to was already over.

2. **A reply read as a menu.** "4. Yes, done" has the shape of a menu's row, and "1. Notes" had too:
the pattern for "No" did not end at the word. The check for a question on the screen read the reply's
own lines, at the turn's end as well as after it, whatever herdr said. A wait raised that way before
the session file closed the turn had no way out but new output.

3. **The moment before the file.** The same reply still rang the person 0.4 s before the file closed
the turn: the screen showed the turn finished, and the reply to compare with was not read yet. The
card was right again at once, the notification had gone out.

## Why nothing caught it

1. It needs a question **and** a finished turn, in that order, with hooks on. No test had the
   two together.
2. Every reply in the tests was a plain sentence.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `9f98d0f2d` | `blocked` is ignored when the session file has closed the turn and the screen shows no work, menu or question (`blockedIsStale`, `src/main/turn-tracker.ts`) | 0.8.255 |
| `26f6e73f7` | a line of the closing reply on file is no question; "No" ends at the word; a wait ends when the file closes the turn and nothing else asks | after 0.8.296 |
| (this commit) | a turn the screen shows as finished waits up to 8 s for the file to close it before its last lines, or `blocked`, count as a question (`closingOnFile`) | after 0.8.313 |

## What holds it now

`tests/stale-blocked-after-turn.test.ts`: the stale word, the reply that reads like a menu, the moment before the file closes the turn, and
the real question that must still ring. A harness with no session file has no reply on file to
compare with: there the second cause can still happen.

## If you see it again

- Put the times side by side: when the session file closed the turn, and when "needs you"
  was raised. The same second points here; minutes later is another cause.
- Read the last ten lines of the reply as a menu would be read (`detectAttention`).
- The rule for a conflict: what the agent wrote in its file is a fact, what somebody read
  off the screen is a guess. A guess may open a question, never reopen a closed turn.
- A wrong "needs you" is worse than a late one: it takes the person's next words.
