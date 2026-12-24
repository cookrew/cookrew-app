# Words still being typed show up in the chat as messages that were sent

## Seen

One draft of several lines appeared as a dozen sent messages, one more with each edit, and
a resting agent read as working. The agent itself got the message once, when it was really
sent. After the first fix, a draft of a **single** line still appeared, but only sometimes.

## Cause

Two, with the same look:

1. **A line break was read as Enter.** The app's box mirrors its draft onto the agent's own
   input line and sends a line break as LF. An agent's input box reads LF as "new line"; only
   CR submits. Cookrew's model of typed input treated LF as submit, as a shell does.
2. **The input box was read as a sent prompt.** When Cookrew starts again and finds an agent
   already at work, it reads that agent's prompt off the screen. The input box looks almost
   like a sent prompt, so the draft standing in it was taken for one.

## Why nothing caught it

The tests typed one line and pressed Enter. The second cause needs an agent at work, a
restart of the app and a draft, all at once. The first fix was real, so the report was
closed while the second cause was still there.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `c109d1f5e` | what LF does depends on what is typed into: a new line for an agent, Enter for a shell (`LineFeedKey`, `src/shared/turn.ts`) | 0.8.263 |
| `e9dd841f1` | the input box is left out when a prompt is read off the screen (`sentPromptOnScreen`); typed words count only while a send is on its way | 0.8.268 |

## What holds it now

`tests/turn.test.ts`, `tests/turn-tracker.test.ts` and `tests/owner-submit.test.ts`. They know
the input boxes of today's harnesses; a harness that draws its box differently is not covered.

## If you see it again

- Compare the chat with the agent's session file first. The message is not in the file: the
  fault is in what Cookrew believes was typed, not in what was sent.
- Such messages live only in the app's memory and are gone after a restart. Look before
  you restart.
- Ask which path made it: typed input, or a screen read after a restart.
