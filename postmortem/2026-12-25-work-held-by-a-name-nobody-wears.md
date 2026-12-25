# Tasks stay "in progress" for days, held by an agent that does not seem to exist

## Seen

On the TODO board 32 of 85 unfinished lines were held by a name no agent had, 20 of them "in
progress". Some agents had two lines for one task. The lines never moved again: the agent
could not finish them, and nobody else may write on a line another agent holds.

The same mistake, elsewhere: a job that reported trouble to "the release manager" by name
went on for weeks after that agent was gone, failing every ten minutes into a log.

## Cause

Agents were addressed by name, and a name is changed under them. A new agent wears the first
words of its prompt; about half a minute later a model gives it a proper name. The rename
reached the pane, the tab and the agent directory, but not the board.

Two parts then disagreed. Cookrew looked for the agent's lines under the new name. The agent
went on writing under the old one, because its system prompt tells it its name once, when it
starts.

## Why nothing caught it

Every test used an agent with one name from beginning to end. On the board an orphaned line
looks like any other: a name, a task, "in progress".

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `4aab3bd94` | a rename moves the lines an agent holds, those it finished and its kind; what an agent writes on the board carries the name its card wears now, whatever name it gave; a task cannot be assigned to a name nobody wears | 0.8.289 |
| `c12317677` | a line keeps the card id of whoever holds or finished it, and a rename moves only lines with that id | after 0.8.291 |

The first fix had the same fault as what it fixed: it still went by the name. Several agents
wear one stand-in in turn, and a rename would have given the next of them every line the
earlier ones left: 33, for a name that ten had worn. It was found in review, on a copy of the
board.

Lines from before the second fix carry no id and stay as they were: which agent they belonged
to is a guess.

## What holds it now

`tests/board-rename.test.ts` (with an earlier wearer's lines on the sheet), and "follows a rename in the middle of a turn" in
`tests/board-turns.test.ts`. They hold the board only. A name kept anywhere else is not covered.

## If you see it again

- Keep the card's id, and look the name up when you show it. If a name is all you have, ask
  what happens to it on a rename, and on the day a second agent wears it.
- Count it: compare the holders on the board with the names of the agents that exist.
- What an agent believes about itself comes from its first prompt and is never corrected.
  Do not rely on it where the daemon knows better.
