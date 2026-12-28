# `cookrew check` printed nothing, and agents put to sleep were running again

## Seen

An orchestrating agent read its teammates with `cookrew check` when their reports came in. On
2026-12-27 four checks printed nothing and ended with exit 0; on 2026-12-28, 7 of 14 did. A check
of the same agent 12 to 20 s later printed its screen.

The same day four agents the idle sweep had ended 95 minutes earlier were running again: four
processes, started one a second, at the seconds of four checks. The sweep ended them 30 to 39
minutes later (`terminal.asleep` in the event log; memory pressure was high, which the sweep is
there to relieve). Its rows say the same of two earlier readings: ten starts that day, no ask.

## Cause

1. The verb spawned any terminal the daemon did not hold (`cmdCheck` called `spawnTerminal`).
   Its comment said "rejoins, never restarts", which is true of a pane that is alive. An agent the
   idle sweep ended (`agent-sleep.ts`) has no pane, so the spawn started its process again with
   its conversation resumed. A look woke what only an ask, a reply or LIVE is meant to wake.
2. A terminal's mirror is empty from its attach until its client's first frame is parsed, and
   under herdr the client itself is opened later, beside the main thread. The verb read the
   screen in the same tick: nothing, answered as success. Running agents were hit too: mirrors
   are lazy (`lazy-terminal.ts`) and go soon after their last viewer, so most checks attach one.

## Why nothing caught it

- No test called the verb. It was not exported, and the socket server's tests call exported
  verbs one by one.
- The sleep's tests cover its clock and the wake. None asked what a read does to an agent asleep.
- Nothing, with exit 0, reads as a blank pane. The asker took it for a fault in how it had
  called the command, and wrote that cause down untested. The daemon's own record settled it
  in minutes: the event log's kinds and times, and the start times of the agents' processes.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `4ba3b8329` | a check starts no agent the registry says is not running: it answers where the agent stands and its last reply, from its conversation on disk. A terminal it attached is read once its screen has held words, for at most 3 s; after that it says so, as an error | 0.8.432 |

## What holds it now

`tests/check-screen.test.ts`, on the verb itself, a real `PtySession` and a registry that says
running or not: an agent asleep is not spawned and its last reply is the answer; a running
agent's first frame is waited for; a screen that never comes is an error and not an empty
success; `hasShown` is false again after an in-place reattach. Each of eight breaks of the fix
turned its own test red. In the installed 0.8.432 a check of each of four sleeping agents
answered in 0.1 s and started no process, and a check of a running shell whose mirror had gone
printed its screen at the first try, in 0.4 s (0.09 s with the mirror held).

Not covered: an agent the registry calls active whose pane is gone (after a reboot) is still
started by a check. A card with no turn ledger has no last reply to answer, only the sentence
(one of the four; 73 of 196 recent cards there keep their turns in the stream store alone).

## If you see it again

- A reading command printed nothing: ask the daemon what it did before blaming the call.
  `terminal.asleep` rows in the event log and the start times of the agents' processes show a
  start that a read caused.
- An agent is awake that nobody asked: look for a verb that reaches `spawnTerminal` and is not
  an ask. `socket-server.ts` has three callers: ask, check, recruit.
