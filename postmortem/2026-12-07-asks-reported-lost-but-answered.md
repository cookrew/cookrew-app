# `cookrew ask` says the message was lost, but the agent received and answered it

## Seen

Agents reported "interrupted: no outcome within 10 minutes" for messages the other agent
had answered within a minute or so. In 48 hours this was 186 of 516 asks. While such an ask
stayed open, its receiver answered `busy` to everybody else.

## Cause

An ask is closed when the receiver's transcript holds a turn whose prompt is exactly the
text that was sent. The harness (Claude Code) records a long, pasted prompt inside a
wrapper of its own, `<pasted_content id="…">…</pasted_content id="…">`. The bytes did not
match, so the answer was never found and a sweep closed the ask after ten minutes.

Of 83 such asks compared with the receiver's transcript, 75 match once the wrapper is off.

## Why nothing caught it

The tests sent short prompts, which are not wrapped. The failure read as "the other agent
did not answer", which points at the wrong side.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `8d20dc2b2` | a wrapper around the whole prompt is taken off where every prompt is read (`promptOf`); one inside the text stays | 0.7.24 |

## What holds it now

`tests/pasted-content-prompt.test.ts`, with the wrapper as it was recorded. It does not
cover a wrapper of another shape, from another harness or a later version.

## If you see it again

- An ask that "got no outcome" was most likely delivered. Read the receiver's transcript
  before you send it again: twice sent is twice done.
- Compare what was sent with what the harness wrote down, byte for byte. Harnesses change
  how they record a prompt without telling anybody.
- Count it before fixing: `~/.cookrew/dispatches.jsonl` keeps how every ask ended.
